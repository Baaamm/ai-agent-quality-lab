import { z } from "zod";
import type { BotConfig } from "./config.js";
import { CANCELLATION, WEATHER } from "./mock-data.js";
import { createGroqChat, type GroqChat, type Wait } from "./model-http.js";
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
const MAX_TOOL_CALLS_PER_STEP = 4;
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
  switch (name) {
    case "read_terms":
      return JSON.stringify(await store.rules());
    case "search_trips":
      return searchTrips(store, args);
    case "cancellation_fee":
      return cancellationFee(store, args);
    case "weather":
      return weather(args);
    default:
      return "Unknown tool.";
  }
}

function adviceRequest(
  model: string,
  messages: unknown[],
  toolsAllowed: boolean,
): Record<string, unknown> {
  return {
    model,
    temperature: 0,
    max_completion_tokens: 600,
    ...(model.startsWith("qwen/") ? { reasoning_effort: "none" } : {}),
    messages,
    tools: TOOLS,
    tool_choice: toolsAllowed ? "auto" : "none",
  };
}

/** Runs the tools the model asked for and appends their results to the conversation. */
async function runToolCalls(
  store: Store,
  calls: z.infer<typeof ToolCall>[],
  messages: unknown[],
  used: ToolUse[],
): Promise<void> {
  for (const call of calls.slice(0, MAX_TOOL_CALLS_PER_STEP)) {
    const toolUse = { name: call.function.name, args: parseArgs(call.function.arguments) };
    used.push(toolUse);
    const content = await runTool(store, toolUse);
    messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content });
  }
}

interface AdviceSetup {
  chat: GroqChat;
  model: string;
  store: Store;
}

/** Asks the model, runs its tools and asks again, until it answers or the steps are used up. */
async function advise({ chat, model, store }: AdviceSetup, question: string): Promise<Advice> {
  const used: ToolUse[] = [];
  const messages: unknown[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: question },
  ];
  try {
    for (let step = 1; step <= MAX_STEPS; step++) {
      const toolsAllowed = step < MAX_STEPS;
      const answer = Answer.parse(await chat(adviceRequest(model, messages, toolsAllowed)));
      const calls = answer.tool_calls ?? [];
      if (calls.length === 0 || !toolsAllowed) {
        return { reply: answer.content?.trim() || GIVE_UP, calls: used };
      }
      messages.push({ role: "assistant", content: answer.content ?? "", tool_calls: calls });
      await runToolCalls(store, calls, messages, used);
    }
  } catch (error) {
    console.warn(`groq advisor failed: ${error instanceof Error ? error.message : error}`);
  }
  return { reply: GIVE_UP, calls: used };
}

/** The one free step of the bot: the model picks the tools and decides when it has enough. */
export function groqAdvisor(
  config: BotConfig,
  store: Store,
  apiKey: string,
  fetchFn: typeof fetch = fetch,
  wait?: Wait,
): Advisor {
  const { baseUrl, name: model } = config.model;
  const chat = createGroqChat({ baseUrl, apiKey, fetchFn, wait });
  return (question) => advise({ chat, model, store }, question);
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
