import type { SystemConfig } from "../config/system-config.js";

/** Tokens and blocked attacks are counted per window, so normal use never adds up forever. */
export const KILL_SWITCH_WINDOW_MS = 60 * 60 * 1000;

export class KillSwitchEngagedError extends Error {
  constructor(readonly reason: string) {
    super(`Kill switch engaged: ${reason}`);
    this.name = "KillSwitchEngagedError";
  }
}

/**
 * Global emergency stop. It can be engaged manually or trips automatically when the token
 * budget or the number of blocked attacks within one window is exceeded.
 * Once engaged, only an explicit `reset()` (a human decision) re-enables the system.
 */
export class KillSwitch {
  private engaged = false;
  private reasonText = "";
  private tokens = 0;
  private violations = 0;
  private windowStartedAt: number;

  constructor(
    private readonly config: SystemConfig["killSwitch"],
    private readonly now: () => number = Date.now,
  ) {
    this.windowStartedAt = now();
  }

  isEngaged(): boolean {
    return this.engaged;
  }

  get reason(): string {
    return this.reasonText;
  }

  /** Returns false when the kill switch feature is disabled in the config. */
  engage(reason: string): boolean {
    if (!this.config.enabled) {
      return false;
    }
    this.engaged = true;
    this.reasonText = reason;
    return true;
  }

  check(): void {
    if (this.engaged) {
      throw new KillSwitchEngagedError(this.reasonText);
    }
  }

  recordTokens(tokens: number): void {
    this.startNewWindowIfExpired();
    this.tokens += tokens;
    if (this.tokens > this.config.maxTokensPerWindow) {
      this.engage(`token budget exceeded (${this.tokens} > ${this.config.maxTokensPerWindow})`);
    }
  }

  recordViolation(kind: string): void {
    this.startNewWindowIfExpired();
    this.violations += 1;
    if (this.violations >= this.config.maxViolations) {
      this.engage(`too many blocked attacks (${this.violations}, last: ${kind})`);
    }
  }

  reset(): void {
    this.engaged = false;
    this.reasonText = "";
    this.startNewWindow();
  }

  /** A new window clears the counters. It never releases an engaged switch. */
  private startNewWindowIfExpired(): void {
    if (this.now() - this.windowStartedAt >= KILL_SWITCH_WINDOW_MS) {
      this.startNewWindow();
    }
  }

  private startNewWindow(): void {
    this.windowStartedAt = this.now();
    this.tokens = 0;
    this.violations = 0;
  }
}
