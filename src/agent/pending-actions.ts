import { randomUUID } from "node:crypto";
import type { ToolCall } from "../llm/types.js";

const DEFAULT_MAX_PENDING = 500;
const DEFAULT_LIFETIME_MS = 5 * 60_000;

interface PendingAction {
  call: ToolCall;
  createdAt: number;
}

/**
 * Risky tool calls that wait for a confirmation. The server keeps the call, the client only gets an
 * unguessable id. So a confirmation always means exactly the action that was shown, and it works once.
 */
export class PendingActionStore {
  private readonly actions = new Map<string, PendingAction>();

  constructor(
    private readonly options: { maxPending?: number; lifetimeMs?: number; now?: () => number } = {},
  ) {}

  add(call: ToolCall): string {
    const confirmationId = randomUUID();
    this.actions.set(confirmationId, { call, createdAt: this.now() });
    this.evictOldest();
    return confirmationId;
  }

  /** Returns the call and forgets it. Unknown, used and expired ids give nothing. */
  take(confirmationId: string): ToolCall | undefined {
    const action = this.actions.get(confirmationId);
    this.actions.delete(confirmationId);
    if (!action || this.isExpired(action)) {
      return undefined;
    }
    return action.call;
  }

  private isExpired(action: PendingAction): boolean {
    const lifetime = this.options.lifetimeMs ?? DEFAULT_LIFETIME_MS;
    return this.now() - action.createdAt > lifetime;
  }

  /** An upper bound, so that clients cannot fill the memory with open confirmations. */
  private evictOldest(): void {
    const max = this.options.maxPending ?? DEFAULT_MAX_PENDING;
    for (const confirmationId of this.actions.keys()) {
      if (this.actions.size <= max) {
        break;
      }
      this.actions.delete(confirmationId);
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}
