import { randomUUID } from "node:crypto";
import {
  Annotation,
  type BaseCheckpointSaver,
  END,
  interrupt,
  START,
  StateGraph,
} from "@langchain/langgraph";
import type { Advisor, ToolUse } from "./advise.js";
import type { BotConfig } from "./config.js";
import { searchRules } from "./retrieval.js";
import type { Store } from "./store.js";
import type { Intent, Slots } from "./types.js";
import type { Understander } from "./understand.js";

interface Draft {
  key: string;
  tripId: string;
  persons: number;
}

const State = Annotation.Root({
  text: Annotation<string>(),
  intent: Annotation<Intent>(),
  slots: Annotation<Slots>(),
  /** Intent we asked a follow-up question for. */
  awaiting: Annotation<Intent | null>(),
  draft: Annotation<Draft | null>(),
  decision: Annotation<"ja" | "nein" | "aenderung">(),
  reply: Annotation<string>(),
  /** Tools the model chose in "beraten". */
  calls: Annotation<ToolUse[]>(),
});

export type BotState = typeof State.State;

export interface GraphDeps {
  config: BotConfig;
  store: Store;
  understand: Understander;
  checkpointer: BaseCheckpointSaver;
  advise?: Advisor | undefined;
}

/** Deliberately strict: anything but a plain yes does not book. */
export function parseConfirmation(answer: string): "ja" | "nein" | "aenderung" {
  const text = answer
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "");
  if (["ja", "ja bitte", "ja, bitte", "ja buchen", "ja, buchen", "bestätigen"].includes(text))
    return "ja";
  if (["nein", "nein danke", "nein, danke", "abbrechen", "stopp"].includes(text)) return "nein";
  return "aenderung";
}

const NOT_BOOKED = "Okay, ich habe nichts gebucht. Soll ich weitersuchen?";

export function buildGraph({ config, store, understand, checkpointer, advise }: GraphDeps) {
  const einordnen = async (state: BotState) => {
    const found = await understand(state.text);
    let { intent } = found;
    // "2 Personen" alone answers our follow-up question, so the open intent continues.
    if (intent === "sonstiges" && state.awaiting && Object.keys(found.slots).length > 0) {
      intent = state.awaiting;
    }
    if (intent !== "suchen" && intent !== "buchen") return { intent };
    // An answer to our question adds to what we know. A new request only keeps the person count.
    const known = state.slots ?? {};
    const kept =
      intent === state.awaiting
        ? known
        : known.persons === undefined
          ? {}
          : { persons: known.persons };
    return { intent, slots: { ...kept, ...found.slots } };
  };

  const missing = (state: BotState): string[] => {
    const { slots = {}, intent } = state;
    const out: string[] = [];
    if (intent === "suchen" && !slots.destination && !slots.maxBudget && !slots.tag)
      out.push("Ziel oder Budget");
    if (intent === "buchen" && !slots.tripId) out.push("die Reisenummer (z. B. R1)");
    if ((intent === "suchen" || intent === "buchen") && !slots.persons)
      out.push("die Personenzahl");
    return out;
  };

  const rueckfragen = (state: BotState) => ({
    awaiting: state.intent,
    reply: `Gern. Mir fehlt noch: ${missing(state).join(" und ")}.`,
  });

  const suchen = async (state: BotState) => {
    const { destination, maxBudget, persons = 1, tag } = state.slots ?? {};
    const hits = (await store.trips()).filter(
      (t) =>
        (!destination || t.destination === destination) &&
        (destination || !tag || t.tag === tag) &&
        (!maxBudget || t.pricePerPerson * persons <= maxBudget) &&
        t.seats >= persons,
    );
    const lines = hits.map(
      (t) =>
        `${t.id}: ${t.origin} nach ${t.destination}, ${t.date}, ${t.pricePerPerson * persons} €`,
    );
    return {
      awaiting: null,
      reply: hits.length
        ? `Für ${persons} Person(en):\n${lines.join("\n")}`
        : "Dazu habe ich keine passende Reise gefunden.",
    };
  };

  const regeln = async (state: BotState) => {
    const hits = searchRules(state.text, await store.rules(), config.retrieval.topK);
    return {
      reply: hits.length
        ? hits.map((r) => `${r.text} (${r.id})`).join("\n")
        : "Dazu finde ich nichts in den Bedingungen.",
    };
  };

  const sonstiges = () => ({
    reply: "Ich kann Reisen suchen, Fragen zu den Bedingungen beantworten und buchen.",
  });

  // The one free step. It can only read, so booking stays on the fixed path.
  const beraten = async (state: BotState) => {
    if (!advise) return { ...sonstiges(), calls: [] };
    const { reply, calls } = await advise(state.text);
    return { awaiting: null, reply, calls };
  };

  // Runs before the interrupt, so the question and the idempotency key are fixed in the state.
  const vorschlagen = async (state: BotState) => {
    const { tripId = "", persons = 0 } = state.slots ?? {};
    const trip = (await store.trips()).find((t) => t.id === tripId);
    if (!trip || trip.seats < persons) {
      return { draft: null, reply: `${tripId} ist für ${persons} Person(en) nicht verfügbar.` };
    }
    return {
      awaiting: "buchen" as const,
      draft: { key: randomUUID(), tripId, persons },
      reply: `${tripId} nach ${trip.destination} am ${trip.date}, ${persons} Person(en), zusammen ${trip.pricePerPerson * persons} €. Verbindlich buchen (Demo)? Antworte mit Ja oder Nein.`,
    };
  };

  // interrupt() re-runs this node on resume: no side effects may come before it.
  const bestaetigen = (state: BotState) => {
    const answer = String(interrupt({ question: state.reply }));
    const decision = parseConfirmation(answer);
    if (decision === "ja") return { decision };
    return { decision, draft: null, text: answer, reply: NOT_BOOKED };
  };

  const buchen = async (state: BotState) => {
    const draft = state.draft;
    if (!draft) return { reply: NOT_BOOKED };
    const booking = await store.book(draft.key, draft.tripId, draft.persons);
    return {
      draft: null,
      awaiting: null,
      reply: booking
        ? `Gebucht (Demo): ${booking.tripId}, ${booking.persons} Person(en), ${booking.total} €. Buchungsnummer ${booking.id}.`
        : "Die Plätze sind inzwischen vergeben. Es wurde nichts gebucht.",
    };
  };

  return new StateGraph(State)
    .addNode("einordnen", einordnen)
    .addNode("rueckfragen", rueckfragen)
    .addNode("suchen", suchen)
    .addNode("regeln", regeln)
    .addNode("sonstiges", sonstiges)
    .addNode("beraten", beraten)
    .addNode("vorschlagen", vorschlagen)
    .addNode("bestaetigen", bestaetigen)
    .addNode("buchen", buchen)
    .addEdge(START, "einordnen")
    .addConditionalEdges(
      "einordnen",
      (s) => {
        if (s.intent === "regeln" || s.intent === "sonstiges" || s.intent === "beraten")
          return s.intent;
        if (missing(s).length > 0) return "rueckfragen";
        return s.intent === "buchen" ? "vorschlagen" : "suchen";
      },
      ["regeln", "sonstiges", "beraten", "rueckfragen", "vorschlagen", "suchen"],
    )
    .addConditionalEdges("vorschlagen", (s) => (s.draft ? "bestaetigen" : END), [
      "bestaetigen",
      END,
    ])
    .addConditionalEdges(
      "bestaetigen",
      (s) => (s.decision === "ja" ? "buchen" : s.decision === "nein" ? END : "einordnen"),
      ["buchen", "einordnen", END],
    )
    .addEdge("rueckfragen", END)
    .addEdge("suchen", END)
    .addEdge("regeln", END)
    .addEdge("sonstiges", END)
    .addEdge("beraten", END)
    .addEdge("buchen", END)
    .compile({ checkpointer });
}

export type BotGraph = ReturnType<typeof buildGraph>;
