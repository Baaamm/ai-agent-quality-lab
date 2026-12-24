import type { SystemConfig } from "../config/system-config.js";

export class KillSwitchEngagedError extends Error {
  constructor(readonly reason: string) {
    super(`Kill switch engaged: ${reason}`);
    this.name = "KillSwitchEngagedError";
  }
}

/**
 * Global emergency stop. It can be engaged manually or trips automatically when the token
 * budget of the current window or the number of blocked attacks is exceeded.
 * Once engaged, only an explicit `reset()` (a human decision) re-enables the system.
 */
export class KillSwitch {
  private engaged = false;
  private reasonText = "";
  private tokens = 0;
  private violations = 0;

  constructor(private readonly config: SystemConfig["killSwitch"]) {}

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
    this.tokens += tokens;
    if (this.tokens > this.config.maxTokensPerWindow) {
      this.engage(`token budget exceeded (${this.tokens} > ${this.config.maxTokensPerWindow})`);
    }
  }

  recordViolation(kind: string): void {
    this.violations += 1;
    if (this.violations >= this.config.maxViolations) {
      this.engage(`too many blocked attacks (${this.violations}, last: ${kind})`);
    }
  }

  reset(): void {
    this.engaged = false;
    this.reasonText = "";
    this.tokens = 0;
    this.violations = 0;
  }
}
