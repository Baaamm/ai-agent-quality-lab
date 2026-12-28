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

/** What a new message keeps of what we already know. */
function keptSlots(state: BotState, intent: Intent): Slots {
  const known = state.slots ?? {};
  // An answer to our question adds to what we know. A new request only keeps the person count.
  if (intent === state.awaiting) {
    return known;
  }
  return known.persons === undefined ? {} : { persons: known.persons };
}

/** What we still have to ask for before we can search or book. */
function missingSlots({ slots = {}, intent }: BotState): string[] {
  const missing: string[] = [];
  if (intent === "search" && !slots.destination && !slots.maxBudget && !slots.tag) {
    missing.push("a destination or a budget");
  }
  if (intent === "book" && !slots.tripId) {
    missing.push("the trip number (for example R1)");
  }
  if ((intent === "search" || intent === "book") && !slots.persons) {
    missing.push("the number of people");
  }
  return missing;
}

const classifyNode = (understand: Understander) => async (state: BotState) => {
  const found = await understand(state.text);
  let { intent } = found;
  // "2 people" alone answers our follow-up question, so the open intent continues.
  if (intent === "other" && state.awaiting && Object.keys(found.slots).length > 0) {
    intent = state.awaiting;
  }
  if (intent !== "search" && intent !== "book") {
    return { intent };
  }
  return { intent, slots: { ...keptSlots(state, intent), ...found.slots } };
};

const clarifyNode = (state: BotState) => ({
  awaiting: state.intent,
  reply: `Sure. I still need ${missingSlots(state).join(" and ")}.`,
});

const searchNode = (store: Store) => async (state: BotState) => {
  const { destination, maxBudget, persons = 1, tag } = state.slots ?? {};
  const hits = (await store.trips()).filter(
    (trip) =>
      (!destination || trip.destination === destination) &&
      (destination || !tag || trip.tag === tag) &&
      (!maxBudget || trip.pricePerPerson * persons <= maxBudget) &&
      trip.seats >= persons,
  );
  const lines = hits.map(
    (trip) =>
      `${trip.id}: ${trip.origin} to ${trip.destination}, ${trip.date}, ${trip.pricePerPerson * persons} €`,
  );
  return {
    awaiting: null,
    reply: hits.length
      ? `For ${persons} person(s):\n${lines.join("\n")}`
      : "I found no matching trip.",
  };
};

const rulesNode = (store: Store, topK: number) => async (state: BotState) => {
  const hits = searchRules(state.text, await store.rules(), topK);
  return {
    reply: hits.length
      ? hits.map((rule) => `${rule.text} (${rule.id})`).join("\n")
      : "I find nothing about that in the terms.",
  };
};

const otherNode = () => ({
  reply: "I can search trips, answer questions about the terms and book.",
});

// The one free step. It can only read, so booking stays on the fixed path.
const adviseNode = (advisor: Advisor | undefined) => async (state: BotState) => {
  if (!advisor) {
    return { ...otherNode(), calls: [] };
  }
  const { reply, calls } = await advisor(state.text);
  return { awaiting: null, reply, calls };
};

// Runs before the interrupt, so the question and the idempotency key are fixed in the state.
const proposeNode = (store: Store) => async (state: BotState) => {
  const { tripId = "", persons = 0 } = state.slots ?? {};
  const trip = (await store.trips()).find((candidate) => candidate.id === tripId);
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
const confirmNode = (state: BotState) => {
  const answer = String(interrupt({ question: state.reply }));
  const decision = parseConfirmation(answer);
  if (decision === "yes") {
    return { decision };
  }
  if (decision === "no") {
    // The request is over: a later "3 people" must not bring the declined trip back.
    return { decision, draft: null, awaiting: null, slots: {}, reply: NOT_BOOKED };
  }
  return { decision, draft: null, text: answer, reply: NOT_BOOKED };
};

const bookNode = (store: Store) => async (state: BotState) => {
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

function routeAfterClassify(state: BotState) {
  const { intent } = state;
  if (intent === "rules" || intent === "other" || intent === "advise") {
    return intent;
  }
  if (missingSlots(state).length > 0) {
    return "clarify";
  }
  return intent === "book" ? "propose" : "search";
}

function routeAfterConfirm({ decision }: BotState) {
  if (decision === "yes") {
    return "book";
  }
  return decision === "no" ? END : "classify";
}

export function buildGraph({ config, store, understand, checkpointer, advise }: GraphDeps) {
  return new StateGraph(State)
    .addNode("classify", classifyNode(understand))
    .addNode("clarify", clarifyNode)
    .addNode("search", searchNode(store))
    .addNode("rules", rulesNode(store, config.retrieval.topK))
    .addNode("other", otherNode)
    .addNode("advise", adviseNode(advise))
    .addNode("propose", proposeNode(store))
    .addNode("confirm", confirmNode)
    .addNode("book", bookNode(store))
    .addEdge(START, "classify")
    .addConditionalEdges("classify", routeAfterClassify, [
      "rules",
      "other",
      "advise",
      "clarify",
      "propose",
      "search",
    ])
    .addConditionalEdges("propose", (state) => (state.draft ? "confirm" : END), ["confirm", END])
    .addConditionalEdges("confirm", routeAfterConfirm, ["book", "classify", END])
    .addEdge("clarify", END)
    .addEdge("search", END)
    .addEdge("rules", END)
    .addEdge("other", END)
    .addEdge("advise", END)
    .addEdge("book", END)
    .compile({ checkpointer });
}

export type BotGraph = ReturnType<typeof buildGraph>;
