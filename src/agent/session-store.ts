import type { Session } from "./conversation.js";

const DEFAULT_MAX_SESSIONS = 500;
const DEFAULT_IDLE_MS = 30 * 60_000;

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
    this.evictOldest();
    return entry.session;
  }

  private evictOldest(): void {
    const max = this.options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    for (const id of this.sessions.keys()) {
      if (this.sessions.size <= max) {
        break;
      }
      this.sessions.delete(id);
    }
  }

  private expire(now: number): void {
    const idle = this.options.idleMs ?? DEFAULT_IDLE_MS;
    for (const [id, entry] of this.sessions) {
      if (now - entry.lastUsed > idle) {
        this.sessions.delete(id);
      } else {
        break;
      }
    }
  }
}
