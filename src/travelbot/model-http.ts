import { setTimeout as sleep } from "node:timers/promises";

const MAX_ATTEMPTS = 8;
const MAX_WAIT_SECONDS = 20;
const BACKOFF_SECONDS = 5;

export const MODEL_TIMEOUT_MS = 30_000;

export type Wait = (ms: number) => Promise<unknown>;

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
      if (response.status === 429 && attempt < MAX_ATTEMPTS) {
        await wait(retryDelayMs(response, attempt));
        continue;
      }
      if (!response.ok) {
        throw new Error(`Groq ${response.status}`);
      }
      const data = (await response.json()) as { choices?: { message?: unknown }[] };
      return data.choices?.[0]?.message;
    }
  };
}
