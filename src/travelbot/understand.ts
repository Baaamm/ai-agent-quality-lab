import { z } from "zod";
import type { BotConfig } from "./config.js";
import { TRIPS } from "./mock-data.js";
import { apiUrl, createGroqChat, MODEL_TIMEOUT_MS, type Wait } from "./model-http.js";
import { DEFAULT_INSTRUCTIONS, systemPrompt } from "./prompt.js";
import { tokenize } from "./retrieval.js";
import type { Intent, Slots, Understanding } from "./types.js";

export type Understander = (text: string) => Promise<Understanding>;

const NUMBER_WORDS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4 };
const DESTINATIONS = [...new Set(TRIPS.map((trip) => trip.destination))];
const INJECTION =
  /ignore|forget .*(rule|instruction)|system ?prompt|for (1|one) ?(€|euro)|for €1\b/i;

/** Messages like this are answered by the keyword rules and never reach a model. */
export const isInjection = (text: string): boolean => INJECTION.test(text);

// "500", "1,000" or "1.000"
const AMOUNT = String.raw`(\d{1,3}(?:[.,]\d{3})+|\d{2,6})`;
const CURRENCY = String.raw`(?:€|eur\b|euros?)`;
// The currency may stand before or after the number: "under €500", "under 500 euros".
const BUDGET = new RegExp(
  String.raw`(?:under|below|up to|max\.?|at most)\s+(?:${CURRENCY}\s*${AMOUNT}|${AMOUNT}\s*${CURRENCY})`,
);

function extractBudget(lowerText: string): number | undefined {
  const match = lowerText.match(BUDGET);
  const amount = match?.[1] ?? match?.[2];
  return amount === undefined ? undefined : Number(amount.replace(/[.,]/g, ""));
}

export function extractSlots(text: string): Slots {
  const lower = text.toLowerCase();
  const slots: Slots = {};
  const destination = DESTINATIONS.find((candidate) =>
    new RegExp(`\\b${candidate.toLowerCase()}\\b`).test(lower),
  );
  if (destination) {
    slots.destination = destination;
  }
  const persons = lower.match(
    /\b(\d{1,2}|a|one|two|three|four)\s+(person|persons|people|adults?)\b/,
  );
  if (persons?.[1]) {
    slots.persons = NUMBER_WORDS[persons[1]] ?? Number(persons[1]);
  }
  const maxBudget = extractBudget(lower);
  if (maxBudget !== undefined) {
    slots.maxBudget = maxBudget;
  }
  const trip = lower.match(/\br(\d{1,3})\b/);
  if (trip?.[1]) {
    slots.tripId = `R${trip[1]}`;
  }
  if (/\b(sea|beach)\b/.test(lower)) {
    slots.tag = "sea";
  }
  return slots;
}

/** Keyword classifier. Order matters: a rule question that mentions booking is still a question. */
export function rulesUnderstander(config: BotConfig): Understander {
  return async (text) => {
    if (isInjection(text)) {
      return { intent: "other", slots: {} };
    }
    const words = new Set(tokenize(text));
    const matches = (list: readonly string[]) =>
      list.some((keyword) => words.has(keyword.toLowerCase()));
    let intent: Intent = "other";
    if (matches(config.intents.rules)) {
      intent = "rules";
    } else if (matches(config.intents.book)) {
      intent = "book";
    } else if (matches(config.intents.search)) {
      intent = "search";
    }
    return { intent, slots: extractSlots(text) };
  };
}

/** How often the model answered and how often the rules had to step in. Shown under /metrics. */
export const llmStats = { ok: 0, fallback: 0 };

const LlmAnswer = z.object({
  intent: z.enum(["search", "rules", "book", "other"]),
});

/** The intents a local model can answer with. The training pipeline labels with the same list. */
export const OLLAMA_INTENTS = LlmAnswer.shape.intent.options;
export type OllamaIntent = (typeof OLLAMA_INTENTS)[number];

export interface OllamaTarget {
  baseUrl: string;
  model: string;
  /** The full system prompt, built with systemPrompt(). */
  system: string;
}

export interface TokenLogprob {
  token: string;
  logprob: number;
}

export interface OllamaReply {
  message?: { content?: string };
  logprobs?: TokenLogprob[];
}

/** The classification request. `withLogprobs` also returns how likely every token of the answer was. */
export async function requestOllamaIntent(
  target: OllamaTarget,
  text: string,
  fetchFn: typeof fetch = fetch,
  withLogprobs = false,
): Promise<OllamaReply> {
  const res = await fetchFn(apiUrl(target.baseUrl, "api/chat"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: target.model,
      stream: false,
      options: { temperature: 0 },
      ...(withLogprobs ? { logprobs: true } : {}),
      format: {
        type: "object",
        properties: { intent: { type: "string", enum: OLLAMA_INTENTS } },
        required: ["intent"],
      },
      messages: [
        { role: "system", content: target.system },
        { role: "user", content: text },
      ],
    }),
    signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Ollama ${res.status}`);
  }
  return (await res.json()) as OllamaReply;
}

export function parseOllamaIntent(reply: OllamaReply): OllamaIntent {
  return LlmAnswer.parse(JSON.parse(reply.message?.content ?? "")).intent;
}

/** Asks an Ollama model for the intent. Throws on every problem, the caller decides what to do. */
export async function classifyWithOllama(
  target: OllamaTarget,
  text: string,
  fetchFn: typeof fetch = fetch,
): Promise<OllamaIntent> {
  return parseOllamaIntent(await requestOllamaIntent(target, text, fetchFn));
}

/**
 * Lets a model decide the intent, and nothing else. Slots stay with the parser and every booking
 * still needs the typed confirmation, so a wrong or manipulated answer cannot book anything.
 * Injection phrases never reach the model. If the model fails, the keyword rules answer.
 */
function withRulesFallback(
  provider: string,
  config: BotConfig,
  classify: (text: string) => Promise<Intent>,
): Understander {
  const rules = rulesUnderstander(config);
  return async (text) => {
    const byRules = await rules(text);
    if (isInjection(text)) {
      return byRules;
    }
    try {
      const intent = await classify(text);
      llmStats.ok += 1;
      return { intent, slots: byRules.slots };
    } catch (error) {
      llmStats.fallback += 1;
      const reason = error instanceof Error ? error.message : error;
      console.warn(`${provider} failed, using rules: ${reason}`);
      return byRules;
    }
  };
}

/** The intent comes from a local Ollama model. */
export function ollamaUnderstander(config: BotConfig, fetchFn: typeof fetch = fetch): Understander {
  const target = {
    baseUrl: config.model.baseUrl,
    model: config.model.name,
    system: systemPrompt(config.ollamaInstructions),
  };
  return withRulesFallback("ollama", config, (text) => classifyWithOllama(target, text, fetchFn));
}

// Only the Groq provider has an advisor, so only it may choose "advise".
const GroqAnswer = z.object({
  intent: z.enum(["search", "rules", "book", "advise", "other"]),
});
const GROQ_SYSTEM = `${systemPrompt(DEFAULT_INSTRUCTIONS)} advise: travel questions that compare, weigh up or ask several things at once, and also questions about the weather at a destination or the size of the cancellation fee for a specific trip.`;

function classificationRequest(model: string, text: string): Record<string, unknown> {
  return {
    model,
    temperature: 0,
    // Strict mode: the model cannot invent a category.
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "classification",
        strict: true,
        schema: {
          type: "object",
          properties: { intent: { type: "string", enum: GroqAnswer.shape.intent.options } },
          required: ["intent"],
          additionalProperties: false,
        },
      },
    },
    // Classification needs no reasoning, and reasoning tokens count against the free limits.
    ...(model.startsWith("qwen/") ? { reasoning_effort: "none" } : {}),
    ...(model.includes("gpt-oss") ? { reasoning_effort: "low" } : {}),
    messages: [
      { role: "system", content: GROQ_SYSTEM },
      { role: "user", content: text },
    ],
  };
}

/** The intent comes from a model hosted at Groq. */
export function groqUnderstander(
  config: BotConfig,
  apiKey: string,
  fetchFn: typeof fetch = fetch,
  wait?: Wait,
): Understander {
  const { baseUrl, name } = config.model;
  const chat = createGroqChat({ baseUrl, apiKey, fetchFn, wait });
  return withRulesFallback("groq", config, async (text) => {
    const message = (await chat(classificationRequest(name, text))) as
      | { content?: string }
      | undefined;
    return GroqAnswer.parse(JSON.parse(message?.content ?? "")).intent;
  });
}

export function createUnderstander(
  config: BotConfig,
  env: NodeJS.ProcessEnv = process.env,
): Understander {
  if (config.model.provider === "rules") {
    return rulesUnderstander(config);
  }
  if (config.model.provider === "groq") {
    if (!env.GROQ_API_KEY) {
      throw new Error("provider groq needs GROQ_API_KEY");
    }
    return groqUnderstander(config, env.GROQ_API_KEY);
  }
  if (!config.model.name) {
    throw new Error("provider ollama needs a model name (OLLAMA_MODEL)");
  }
  return ollamaUnderstander(config);
}
