import pg from "pg";
import type { TurnHandler } from "./turn.js";

/** First half of the advisory lock key, so session locks never collide with other locks. */
const SESSION_LOCK_CLASS = 727002;
const LOCK_TIMEOUT_MS = 30_000;

export interface SessionLock {
  /** Lets only one turn per session run at a time, across all pods. */
  protect(handler: TurnHandler): TurnHandler;
  close(): Promise<void>;
}

/** `connections` must be at least the number of turns this process runs at the same time. */
export function postgresSessionLock(connectionString: string, connections: number): SessionLock {
  // An own pool: a waiting lock must not take the connections that a running turn needs.
  const pool = new pg.Pool({ connectionString, max: connections, lock_timeout: LOCK_TIMEOUT_MS });
  return {
    protect: (handler) => ({
      send: async (sessionId, message) => {
        const client = await pool.connect();
        let locked = false;
        try {
          await client.query("SELECT pg_advisory_lock($1, hashtext($2))", [
            SESSION_LOCK_CLASS,
            sessionId,
          ]);
          locked = true;
          return await handler.send(sessionId, message);
        } finally {
          await releaseLock(client, sessionId, locked);
        }
      },
    }),
    close: () => pool.end(),
  };
}

async function releaseLock(
  client: pg.PoolClient,
  sessionId: string,
  locked: boolean,
): Promise<void> {
  if (!locked) {
    client.release();
    return;
  }
  try {
    await client.query("SELECT pg_advisory_unlock($1, hashtext($2))", [
      SESSION_LOCK_CLASS,
      sessionId,
    ]);
    client.release();
  } catch {
    // Closing the connection frees the lock as well.
    client.release(true);
  }
}
