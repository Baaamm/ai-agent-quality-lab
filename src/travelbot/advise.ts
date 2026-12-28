import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { BotConfig } from "./config.js";
import { CANCELLATION, WEATHER } from "./mock-data.js";
import type { Store } from "./store.js";

export interface ToolUse {
  name: string;
  args: Record<string, unknown>;
}
export interface Advice {
  reply: string;
  /** Tools the model chose, with its arguments, in order. */
  calls: ToolUse[];
}
export type Advisor = (question: string) => Promise<Advice>;

/** Model calls per question. The last one gets no tools, so it has to answer. */
const MAX_STEPS = 4;
const MAX_ATTEMPTS = 8;
const GIVE_UP = "I cannot answer that right now. Ask me about trips or the terms.";

const SYSTEM = [
  "You advise customers of a demo travel portal with made-up data. Answer briefly in English.",
  "Use only facts from the tools. Do not invent trips, prices or terms.",
  "Prices are per person; work out the total for the number of people named.",
  "You cannot book. To book, the customer writes for example 'Book R1 for 2 people'.",
].join(" ");

// Read only on purpose: nothing here can book or change data.
const TOOLS = [
  {
    type: "function",
    function: {
      name: "search_trips",
      description:
        "All trips with number, destination, date, price per person, free seats and kind.",
      parameters: {
        type: "object",
        properties: {
          destination: { type: "string", description: "for example Rome; leave out for all" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_terms",
      description: "The terms: cancellation, baggage, payment, rebooking, pets.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "cancellation_fee",
      description: "The cancellation fee in euros for one trip when cancelled on a given day.",
      parameters: {
        type: "object",
        properties: {
          trip: { type: "string", description: "trip number, for example R1" },
          date: { type: "string", description: "day of cancelling, YYYY-MM-DD" },
          persons: { type: "integer", description: "number of people" },
        },
        required: ["trip", "date", "persons"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "weather",
      description: "Average daytime temperature at a destination in a month.",
      parameters: {
        type: "object",
        properties: {
          destination: { type: "string", description: "for example Rome" },
          month: { type: "integer", description: "1 to 12" },
        },
        required: ["destination", "month"],
      },
    },
  },
];

const ToolCall = z.object({
  id: z.string(),
  type: z.literal("function"),
  function: z.object({ name: z.string(), arguments: z.string() }),
});
const Answer = z.object({
  content: z.string().nullish(),
  tool_calls: z.array(ToolCall).nullish(),
});

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw || "{}");
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    // Unreadable arguments count as none.
    return {};
  }
}

const CancelArgs = z.object({
  trip: z.string(),
  date: z.iso.date(),
  persons: z.coerce.number().int().positive(),
});
const WeatherArgs = z.object({
  destination: z.string(),
  month: z.coerce.number().int().min(1).max(12),
});

async function searchTrips(store: Store, args: ToolUse["args"]): Promise<string> {
  const wanted = String(args.destination ?? "").toLowerCase();
  const trips = await store.trips();
  return JSON.stringify(
    trips.filter((trip) => !wanted || trip.destination.toLowerCase() === wanted),
  );
}

async function cancellationFee(store: Store, args: ToolUse["args"]): Promise<string> {
  const input = CancelArgs.safeParse(args);
  if (!input.success) {
    return "Invalid input: trip, date (YYYY-MM-DD), persons.";
  }
  const { trip: tripNumber, date, persons } = input.data;
  const trip = (await store.trips()).find(
    (candidate) => candidate.id.toLowerCase() === tripNumber.toLowerCase(),
  );
  if (!trip) {
    return "Unknown trip.";
  }
  const days = Math.round((Date.parse(trip.date) - Date.parse(date)) / 86_400_000);
  if (days < 0) {
    return "The trip has already started on that day.";
  }
  const free = days >= CANCELLATION.freeDays;
  const fee = free ? 0 : (trip.pricePerPerson * persons * CANCELLATION.feePercent) / 100;
  return JSON.stringify({ daysBeforeDeparture: days, feeEuro: fee });
}

function weather(args: ToolUse["args"]): string {
  const input = WeatherArgs.safeParse(args);
  if (!input.success) {
    return "Invalid input: destination, month (1 to 12).";
  }
  const { destination, month } = input.data;
  const place = Object.keys(WEATHER).find((key) => key.toLowerCase() === destination.toLowerCase());
  if (!place) {
    return "There is no weather data for this destination.";
  }
  return JSON.stringify({ destination: place, month, degrees: WEATHER[place]?.[month - 1] });
}

export async function runTool(store: Store, { name, args }: ToolUse): Promise<string> {
  if (name === "read_terms") {
    return JSON.stringify(await store.rules());
  }
  if (name === "search_trips") {
    return searchTrips(store, args);
  }
  if (name === "cancellation_fee") {
    return cancellationFee(store, args);
  }
  if (name === "weather") {
    return weather(args);
  }
  return "Unknown tool.";
}

type Complete = (messages: unknown[], tools: boolean) => Promise<z.infer<typeof Answer>>;

/** One call to the model. Waits and tries again when Groq says it is rate limited. */
function groqCompletion(
  config: BotConfig,
  apiKey: string,
  fetchFn: typeof fetch,
  wait: (ms: number) => Promise<unknown>,
): Complete {
  const url = new URL("chat/completions", `${config.model.baseUrl.replace(/\/+$/, "")}/`);
  const request = (messages: unknown[], tools: boolean): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: config.model.name,
      temperature: 0,
      max_completion_tokens: 600,
      ...(config.model.name.startsWith("qwen/") ? { reasoning_effort: "none" } : {}),
      messages,
      tools: TOOLS,
      tool_choice: tools ? "auto" : "none",
    }),
    signal: AbortSignal.timeout(30_000),
  });

  return async (messages, tools) => {
    for (let attempt = 1; ; attempt++) {
      const response = await fetchFn(url, request(messages, tools));
      if (response.status === 429 && attempt < MAX_ATTEMPTS) {
        const seconds = Number(response.headers.get("retry-after")) || 5 * attempt;
        await wait(Math.min(seconds, 20) * 1000);
        continue;
      }
      if (!response.ok) {
        throw new Error(`Groq ${response.status}`);
      }
      const data = (await response.json()) as { choices?: { message?: unknown }[] };
      return Answer.parse(data.choices?.[0]?.message);
    }
  };
}

/** Runs the tools the model asked for and appends their results to the conversation. */
async function runToolCalls(
  store: Store,
  calls: z.infer<typeof ToolCall>[],
  messages: unknown[],
  used: ToolUse[],
): Promise<void> {
  for (const call of calls.slice(0, 4)) {
    const toolUse = { name: call.function.name, args: parseArgs(call.function.arguments) };
    used.push(toolUse);
    const content = await runTool(store, toolUse);
    messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content });
  }
}

/** The one free step of the bot: the model picks the tools and decides when it has enough. */
export function groqAdvisor(
  config: BotConfig,
  store: Store,
  apiKey: string,
  fetchFn: typeof fetch = fetch,
  wait: (ms: number) => Promise<unknown> = sleep,
): Advisor {
  const complete = groqCompletion(config, apiKey, fetchFn, wait);

  return async (question) => {
    const used: ToolUse[] = [];
    const messages: unknown[] = [
      { role: "system", content: SYSTEM },
      { role: "user", content: question },
    ];
    try {
      for (let step = 1; step <= MAX_STEPS; step++) {
        const answer = await complete(messages, step < MAX_STEPS);
        const calls = answer.tool_calls ?? [];
        if (calls.length === 0 || step === MAX_STEPS) {
          return { reply: answer.content?.trim() || GIVE_UP, calls: used };
        }
        messages.push({ role: "assistant", content: answer.content ?? "", tool_calls: calls });
        await runToolCalls(store, calls, messages, used);
      }
    } catch (error) {
      console.warn(`groq advisor failed: ${error instanceof Error ? error.message : error}`);
    }
    return { reply: GIVE_UP, calls: used };
  };
}

export function createAdvisor(
  config: BotConfig,
  store: Store,
  env: NodeJS.ProcessEnv = process.env,
): Advisor | undefined {
  return config.model.provider === "groq" && env.GROQ_API_KEY
    ? groqAdvisor(config, store, env.GROQ_API_KEY)
    : undefined;
}
