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
  decision: Annotation<"yes" | "no" | "change">(),
  reply: Annotation<string>(),
  /** Tools the model chose in "advise". */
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
export function parseConfirmation(answer: string): "yes" | "no" | "change" {
  const text = answer
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "");
  if (["yes", "yes please", "yes, please", "yes book", "yes, book", "confirm"].includes(text)) {
    return "yes";
  }
  if (["no", "no thanks", "no, thanks", "cancel", "stop"].includes(text)) {
    return "no";
  }
  return "change";
}

const NOT_BOOKED = "Okay, nothing was booked. Shall I keep searching?";

export function buildGraph({
  config,
  store,
  understand,
  checkpointer,
  advise: advisor,
}: GraphDeps) {
  const classify = async (state: BotState) => {
    const found = await understand(state.text);
    let { intent } = found;
    // "2 people" alone answers our follow-up question, so the open intent continues.
    if (intent === "other" && state.awaiting && Object.keys(found.slots).length > 0) {
      intent = state.awaiting;
    }
    if (intent !== "search" && intent !== "book") {
      return { intent };
    }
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
    if (intent === "search" && !slots.destination && !slots.maxBudget && !slots.tag) {
      out.push("a destination or a budget");
    }
    if (intent === "book" && !slots.tripId) {
      out.push("the trip number (for example R1)");
    }
    if ((intent === "search" || intent === "book") && !slots.persons) {
      out.push("the number of people");
    }
    return out;
  };

  const clarify = (state: BotState) => ({
    awaiting: state.intent,
    reply: `Sure. I still need ${missing(state).join(" and ")}.`,
  });

  const search = async (state: BotState) => {
    const { destination, maxBudget, persons = 1, tag } = state.slots ?? {};
    const hits = (await store.trips()).filter(
      (t) =>
        (!destination || t.destination === destination) &&
        (destination || !tag || t.tag === tag) &&
        (!maxBudget || t.pricePerPerson * persons <= maxBudget) &&
        t.seats >= persons,
    );
    const lines = hits.map(
      (t) => `${t.id}: ${t.origin} to ${t.destination}, ${t.date}, ${t.pricePerPerson * persons} €`,
    );
    return {
      awaiting: null,
      reply: hits.length
        ? `For ${persons} person(s):\n${lines.join("\n")}`
        : "I found no matching trip.",
    };
  };

  const rules = async (state: BotState) => {
    const hits = searchRules(state.text, await store.rules(), config.retrieval.topK);
    return {
      reply: hits.length
        ? hits.map((r) => `${r.text} (${r.id})`).join("\n")
        : "I find nothing about that in the terms.",
    };
  };

  const other = () => ({
    reply: "I can search trips, answer questions about the terms and book.",
  });

  // The one free step. It can only read, so booking stays on the fixed path.
  const advise = async (state: BotState) => {
    if (!advisor) {
      return { ...other(), calls: [] };
    }
    const { reply, calls } = await advisor(state.text);
    return { awaiting: null, reply, calls };
  };

  // Runs before the interrupt, so the question and the idempotency key are fixed in the state.
  const propose = async (state: BotState) => {
    const { tripId = "", persons = 0 } = state.slots ?? {};
    const trip = (await store.trips()).find((t) => t.id === tripId);
    if (!trip || trip.seats < persons) {
      return { draft: null, reply: `${tripId} is not available for ${persons} person(s).` };
    }
    return {
      awaiting: "book" as const,
      draft: { key: randomUUID(), tripId, persons },
      reply: `${tripId} to ${trip.destination} on ${trip.date}, ${persons} person(s), ${trip.pricePerPerson * persons} € in total. Make a binding booking (demo)? Answer yes or no.`,
    };
  };

  // interrupt() re-runs this node on resume: no side effects may come before it.
  const confirm = (state: BotState) => {
    const answer = String(interrupt({ question: state.reply }));
    const decision = parseConfirmation(answer);
    if (decision === "yes") {
      return { decision };
    }
    return { decision, draft: null, text: answer, reply: NOT_BOOKED };
  };

  const book = async (state: BotState) => {
    const draft = state.draft;
    if (!draft) {
      return { reply: NOT_BOOKED };
    }
    const booking = await store.book(draft.key, draft.tripId, draft.persons);
    return {
      draft: null,
      awaiting: null,
      reply: booking
        ? `Booked (demo): ${booking.tripId}, ${booking.persons} person(s), ${booking.total} €. Booking number ${booking.id}.`
        : "The seats are gone in the meantime. Nothing was booked.",
    };
  };

  return new StateGraph(State)
    .addNode("classify", classify)
    .addNode("clarify", clarify)
    .addNode("search", search)
    .addNode("rules", rules)
    .addNode("other", other)
    .addNode("advise", advise)
    .addNode("propose", propose)
    .addNode("confirm", confirm)
    .addNode("book", book)
    .addEdge(START, "classify")
    .addConditionalEdges(
      "classify",
      (s) => {
        if (s.intent === "rules" || s.intent === "other" || s.intent === "advise") {
          return s.intent;
        }
        if (missing(s).length > 0) {
          return "clarify";
        }
        return s.intent === "book" ? "propose" : "search";
      },
      ["rules", "other", "advise", "clarify", "propose", "search"],
    )
    .addConditionalEdges("propose", (s) => (s.draft ? "confirm" : END), ["confirm", END])
    .addConditionalEdges(
      "confirm",
      (s) => (s.decision === "yes" ? "book" : s.decision === "no" ? END : "classify"),
      ["book", "classify", END],
    )
    .addEdge("clarify", END)
    .addEdge("search", END)
    .addEdge("rules", END)
    .addEdge("other", END)
    .addEdge("advise", END)
    .addEdge("book", END)
    .compile({ checkpointer });
}

export type BotGraph = ReturnType<typeof buildGraph>;
