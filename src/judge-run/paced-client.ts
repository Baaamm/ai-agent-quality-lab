import { setTimeout as sleep } from "node:timers/promises";
import { type ChatClient, type ChatRequest, type ChatResponse, LlmError } from "../llm/types.js";

export interface Pace {
  /** Pause before every request, so the limits per minute hold. */
  intervalMs: number;
  /** Pause after HTTP 429. */
  backoffMs: number;
  maxAttempts: number;
}

/** 10 requests and 8,000 tokens per minute are free at Groq; one judgement needs about 1,500 tokens. */
export const FREE_PLAN_PACE: Pace = { intervalMs: 15_000, backoffMs: 60_000, maxAttempts: 3 };

const isRateLimited = (error: unknown): boolean =>
  error instanceof LlmError && error.status === 429;

/** Sends one request after the other and waits in between. */
export class PacedClient implements ChatClient {
  requests = 0;

  constructor(
    private readonly client: ChatClient,
    private readonly pace: Pace = FREE_PLAN_PACE,
  ) {}

  async chat(request: ChatRequest): Promise<ChatResponse> {
    for (let attempt = 1; ; attempt++) {
      await sleep(this.pace.intervalMs);
      this.requests += 1;
      try {
        return await this.client.chat(request);
      } catch (error) {
        if (!isRateLimited(error) || attempt >= this.pace.maxAttempts) {
          throw error;
        }
        await sleep(this.pace.backoffMs);
      }
    }
  }
}
