import type { SystemConfig } from "../config/system-config.js";
import { contentTerms, estimateTokens, stem } from "../util/text.js";
import type { Agent, AgentResult, AgentRunOptions } from "./agent.js";

export interface Turn {
  question: string;
  answer: string;
}

type ConversationConfig = SystemConfig["conversation"];

/** Newest turns that fit both the turn limit and the token budget (oldest are dropped first). */
export function selectHistory(turns: readonly Turn[], config: ConversationConfig): Turn[] {
  if (config.maxTurns <= 0) {
    return [];
  }
  const picked = turns.slice(-config.maxTurns);
  const cost = (turn: Turn) => estimateTokens(turn.question) + estimateTokens(turn.answer);
  let total = picked.reduce((sum, turn) => sum + cost(turn), 0);
  while (picked.length > 0 && total > config.maxHistoryTokens) {
    const dropped = picked.shift();
    if (dropped) {
      total -= cost(dropped);
    }
  }
  return picked;
}

const LEADING_CONNECTIVE = /^\s*(and|also|then|but)\s+/i;
const PRONOUN = /\b(it|that|this|these|those)\b/i;

/** Words that carry no topic. A question made only of these cannot be answered on its own. */
const FILLER = new Set(
  (
    "look looks exactly explain explained mean means mine regarding apply applies regulated long " +
    "often many much quickly take takes please tell work works"
  )
    .split(/\s+/)
    .map(stem),
);

/** True when nothing but filler is left, e.g. "And what about that?". */
function isElliptical(question: string): boolean {
  return contentTerms(question).every((term) => FILLER.has(term));
}

/** The words of a question that carry its topic, in their original form. */
function subjectOf(question: string): string | undefined {
  const words = (question.match(/\p{L}[\p{L}-]*/gu) ?? []).filter((word) =>
    contentTerms(word).some((term) => !FILLER.has(term)),
  );
  return words.length > 0 ? words.join(" ") : undefined;
}

/**
 * Turns a topic-less follow-up ("And what about that?") into a standalone question by
 * naming the subject of the previous turn. This is a transparent heuristic for simple English follow-ups; with a real model a
 * "condense question" prompt is the usual replacement. Anything it is unsure about is returned
 * unchanged.
 */
export function condenseQuestion(question: string, history: readonly Turn[]): string {
  const last = history[history.length - 1];
  if (!last) {
    return question;
  }
  const subject = subjectOf(last.question);
  // Only questions without a topic of their own are rewritten. Adding the previous subject to a
  // question that already names its topic pulls retrieval towards the old topic.
  if (!subject || !isElliptical(question)) {
    return question;
  }
  const stripped = question.replace(LEADING_CONNECTIVE, "");
  return PRONOUN.test(stripped)
    ? stripped.replace(PRONOUN, `the ${subject}`)
    : `${subject}: ${stripped}`;
}

/**
 * One user's conversation. Only successful turns are remembered: refused, blocked and failed
 * turns never enter the history, so an attack that was stopped cannot be replayed later.
 */
export class Session {
  private readonly turns: Turn[] = [];

  constructor(
    private readonly agent: Agent,
    private readonly config: ConversationConfig,
  ) {}

  get length(): number {
    return this.turns.length;
  }

  async ask(
    question: string,
    options: Omit<AgentRunOptions, "history"> = {},
  ): Promise<AgentResult> {
    const history = selectHistory(this.turns, this.config);
    const result = await this.agent.run(question, { ...options, history });
    if (result.status === "ok") {
      this.turns.push({ question, answer: result.answer });
    }
    return result;
  }
}
