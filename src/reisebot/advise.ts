import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import type { BotConfig } from "./config.js";
import type { Store } from "./store.js";

export interface Advice {
  reply: string;
  /** Tools the model chose, in order. */
  tools: string[];
}
export type Advisor = (question: string) => Promise<Advice>;

/** Model calls per question. The last one gets no tools, so it has to answer. */
const MAX_STEPS = 4;
const MAX_ATTEMPTS = 8;
const GIVE_UP =
  "Das kann ich gerade nicht beantworten. Frag mich nach Reisen oder den Bedingungen.";

const SYSTEM = [
  "Du berätst Kunden eines Demo-Reiseportals mit erfundenen Daten. Antworte kurz auf Deutsch.",
  "Nutze nur Angaben aus den Werkzeugen. Erfinde keine Reisen, Preise oder Regeln.",
  "Preise sind pro Person; rechne den Gesamtpreis für die genannte Personenzahl aus.",
  "Du kannst nicht buchen. Zum Buchen schreibt der Kunde z. B. 'Buche R1 für 2 Personen'.",
].join(" ");

// Read only on purpose: nothing here can book or change data.
const TOOLS = [
  {
    type: "function",
    function: {
      name: "suche_reisen",
      description: "Alle Reisen mit Nummer, Ziel, Datum, Preis pro Person, freien Plätzen und Art.",
      parameters: {
        type: "object",
        properties: { ziel: { type: "string", description: "z. B. Rom; weglassen für alle" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "lies_regeln",
      description: "Die Bedingungen: Storno, Gepäck, Zahlung, Umbuchung, Haustiere.",
      parameters: { type: "object", properties: {} },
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

async function runTool(store: Store, name: string, args: string): Promise<string> {
  if (name === "lies_regeln") return JSON.stringify(await store.rules());
  if (name !== "suche_reisen") return "Unbekanntes Werkzeug.";
  let wanted = "";
  try {
    wanted = String((JSON.parse(args || "{}") as { ziel?: unknown }).ziel ?? "").toLowerCase();
  } catch {
    // Unreadable arguments: list everything.
  }
  const trips = await store.trips();
  return JSON.stringify(trips.filter((t) => !wanted || t.destination.toLowerCase() === wanted));
}

/** The one free step of the bot: the model picks the tools and decides when it has enough. */
export function groqAdvisor(
  config: BotConfig,
  store: Store,
  apiKey: string,
  fetchFn: typeof fetch = fetch,
  wait: (ms: number) => Promise<unknown> = sleep,
): Advisor {
  const url = new URL("chat/completions", `${config.model.baseUrl.replace(/\/+$/, "")}/`);
  const complete = async (messages: unknown[], tools: boolean) => {
    for (let attempt = 1; ; attempt++) {
      const res = await fetchFn(url, {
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
      if (res.status === 429 && attempt < MAX_ATTEMPTS) {
        const seconds = Number(res.headers.get("retry-after")) || 5 * attempt;
        await wait(Math.min(seconds, 20) * 1000);
        continue;
      }
      if (!res.ok) throw new Error(`Groq ${res.status}`);
      const data = (await res.json()) as { choices?: { message?: unknown }[] };
      return Answer.parse(data.choices?.[0]?.message);
    }
  };

  return async (question) => {
    const used: string[] = [];
    const messages: unknown[] = [
      { role: "system", content: SYSTEM },
      { role: "user", content: question },
    ];
    try {
      for (let step = 1; step <= MAX_STEPS; step++) {
        const answer = await complete(messages, step < MAX_STEPS);
        const calls = answer.tool_calls ?? [];
        if (calls.length === 0 || step === MAX_STEPS) {
          return { reply: answer.content?.trim() || GIVE_UP, tools: used };
        }
        messages.push({ role: "assistant", content: answer.content ?? "", tool_calls: calls });
        for (const call of calls.slice(0, 4)) {
          used.push(call.function.name);
          const content = await runTool(store, call.function.name, call.function.arguments);
          messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content });
        }
      }
    } catch (err) {
      console.warn(`groq advisor failed: ${err instanceof Error ? err.message : err}`);
    }
    return { reply: GIVE_UP, tools: used };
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
