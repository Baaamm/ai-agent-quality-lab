import type { Session } from "./conversation.js";

/**
 * Keeps conversations in memory with an upper bound and an idle timeout, so unbounded client
 * input cannot exhaust memory. Sessions are lost on restart; use an external store to persist.
 */
export class SessionStore {
  private readonly sessions = new Map<string, { session: Session; lastUsed: number }>();

  constructor(
    private readonly create: () => Session,
    private readonly options: { maxSessions?: number; idleMs?: number; now?: () => number } = {},
  ) {}

  get size(): number {
    return this.sessions.size;
  }

  get(id: string): Session {
    const now = (this.options.now ?? Date.now)();
    this.expire(now);
    const existing = this.sessions.get(id);
    // Re-insert so the Map order stays "least recently used first".
    this.sessions.delete(id);
    const entry = existing ?? { session: this.create(), lastUsed: now };
    entry.lastUsed = now;
    this.sessions.set(id, entry);
    const max = this.options.maxSessions ?? 500;
    while (this.sessions.size > max) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.sessions.delete(oldest);
    }
    return entry.session;
  }

  private expire(now: number): void {
    const idle = this.options.idleMs ?? 30 * 60_000;
    for (const [id, entry] of this.sessions) {
      if (now - entry.lastUsed > idle) {
        this.sessions.delete(id);
      } else {
        break;
      }
    }
  }
}
