import { setTimeout as sleep } from "node:timers/promises";

const MAX_ATTEMPTS = 8;
const MAX_WAIT_SECONDS = 20;
const BACKOFF_SECONDS = 5;

export const MODEL_TIMEOUT_MS = 30_000;

export type Wait = (ms: number) => Promise<unknown>;

/** What this process has asked of Groq. The free plan limits all of it, so the eval prints it. */
export const groqStats = {
  requests: 0,
  rateLimited: 0,
  promptTokens: 0,
  completionTokens: 0,
  /** From the last response: how many requests are left today. null when Groq did not say. */
  remainingToday: null as number | null,
};

interface Completion {
  choices?: { message?: unknown }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function countResponse(response: Response): void {
  groqStats.requests += 1;
  if (response.status === 429) {
    groqStats.rateLimited += 1;
  }
  const remaining = response.headers.get("x-ratelimit-remaining-requests");
  if (remaining !== null) {
    groqStats.remainingToday = Number(remaining);
  }
}

function countTokens({ usage }: Completion): void {
  groqStats.promptTokens += usage?.prompt_tokens ?? 0;
  groqStats.completionTokens += usage?.completion_tokens ?? 0;
}

export function formatGroqStats(stats: typeof groqStats = groqStats): string {
  return (
    `Groq requests ${stats.requests}, of them rate limited ${stats.rateLimited}; ` +
    `tokens ${stats.promptTokens} in, ${stats.completionTokens} out; ` +
    `requests left today ${stats.remainingToday ?? "unknown"}`
  );
}

/** Joins a base URL with a path, whether or not the base URL ends with a slash. */
export function apiUrl(baseUrl: string, path: string): URL {
  return new URL(path, `${baseUrl.replace(/\/+$/, "")}/`);
}

export interface GroqOptions {
  baseUrl: string;
  apiKey: string;
  fetchFn: typeof fetch;
  wait?: Wait | undefined;
}

/** Sends one request body and returns the message of the first choice. */
export type GroqChat = (body: Record<string, unknown>) => Promise<unknown>;

/** As long as the server asks for, otherwise a bit longer after every attempt. */
function retryDelayMs(response: Response, attempt: number): number {
  const seconds = Number(response.headers.get("retry-after")) || BACKOFF_SECONDS * attempt;
  return Math.min(seconds, MAX_WAIT_SECONDS) * 1000;
}

/**
 * Chat completions of Groq's OpenAI compatible API. The free plan limits tokens per minute, so a
 * rate limited request (HTTP 429) waits and is sent again.
 */
export function createGroqChat(options: GroqOptions): GroqChat {
  const { apiKey, fetchFn, wait = sleep } = options;
  const url = apiUrl(options.baseUrl, "chat/completions");

  return async (body) => {
    for (let attempt = 1; ; attempt++) {
      const response = await fetchFn(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      });
      countResponse(response);
      if (response.status === 429 && attempt < MAX_ATTEMPTS) {
        await wait(retryDelayMs(response, attempt));
        continue;
      }
      if (!response.ok) {
        throw new Error(`Groq ${response.status}`);
      }
      const data = (await response.json()) as Completion;
      countTokens(data);
      return data.choices?.[0]?.message;
    }
  };
}
