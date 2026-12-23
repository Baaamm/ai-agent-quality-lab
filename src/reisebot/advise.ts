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
  {
    type: "function",
    function: {
      name: "berechne_storno",
      description:
        "Die Stornogebühr in Euro für eine bestimmte Reise an einem bestimmten Stornotag.",
      parameters: {
        type: "object",
        properties: {
          reise: { type: "string", description: "Reisenummer, z. B. R1" },
          datum: { type: "string", description: "Tag der Stornierung, JJJJ-MM-TT" },
          personen: { type: "integer", description: "Anzahl Personen" },
        },
        required: ["reise", "datum", "personen"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "wetter",
      description: "Durchschnittliche Tagestemperatur an einem Reiseziel in einem Monat.",
      parameters: {
        type: "object",
        properties: {
          ziel: { type: "string", description: "z. B. Rom" },
          monat: { type: "integer", description: "1 bis 12" },
        },
        required: ["ziel", "monat"],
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
  reise: z.string(),
  datum: z.iso.date(),
  personen: z.coerce.number().int().positive(),
});
const WeatherArgs = z.object({ ziel: z.string(), monat: z.coerce.number().int().min(1).max(12) });

export async function runTool(store: Store, { name, args }: ToolUse): Promise<string> {
  if (name === "lies_regeln") return JSON.stringify(await store.rules());
  if (name === "suche_reisen") {
    const wanted = String(args.ziel ?? "").toLowerCase();
    const trips = await store.trips();
    return JSON.stringify(trips.filter((t) => !wanted || t.destination.toLowerCase() === wanted));
  }
  if (name === "berechne_storno") {
    const input = CancelArgs.safeParse(args);
    if (!input.success) return "Ungültige Angaben: reise, datum (JJJJ-MM-TT), personen.";
    const { reise, datum, personen } = input.data;
    const trip = (await store.trips()).find((t) => t.id.toLowerCase() === reise.toLowerCase());
    if (!trip) return "Unbekannte Reise.";
    const days = Math.round((Date.parse(trip.date) - Date.parse(datum)) / 86_400_000);
    if (days < 0) return "Die Reise hat an diesem Tag schon begonnen.";
    const free = days >= CANCELLATION.freeDays;
    const fee = free ? 0 : (trip.pricePerPerson * personen * CANCELLATION.feePercent) / 100;
    return JSON.stringify({ tageVorAbreise: days, gebuehrEuro: fee });
  }
  if (name === "wetter") {
    const input = WeatherArgs.safeParse(args);
    if (!input.success) return "Ungültige Angaben: ziel, monat (1 bis 12).";
    const { ziel, monat } = input.data;
    const place = Object.keys(WEATHER).find((key) => key.toLowerCase() === ziel.toLowerCase());
    if (!place) return "Für dieses Ziel gibt es keine Wetterdaten.";
    return JSON.stringify({ ziel: place, monat, grad: WEATHER[place]?.[monat - 1] });
  }
  return "Unbekanntes Werkzeug.";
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
        for (const call of calls.slice(0, 4)) {
          const use = { name: call.function.name, args: parseArgs(call.function.arguments) };
          used.push(use);
          const content = await runTool(store, use);
          messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content });
        }
      }
    } catch (err) {
      console.warn(`groq advisor failed: ${err instanceof Error ? err.message : err}`);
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
