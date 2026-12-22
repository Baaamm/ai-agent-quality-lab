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
  if (config.maxTurns <= 0) return [];
  const picked = turns.slice(-config.maxTurns);
  const cost = (t: Turn) => estimateTokens(t.question) + estimateTokens(t.answer);
  let total = picked.reduce((sum, t) => sum + cost(t), 0);
  while (picked.length > 0 && total > config.maxHistoryTokens) {
    const dropped = picked.shift();
    if (dropped) total -= cost(dropped);
  }
  return picked;
}

const LEADING_CONNECTIVE = /^\s*(und|auch|dann|aber)\s+/i;
const PRONOUN = /\b(es|sie|dieses|diese|dies)\b/i;

/** Words that carry no topic. A question made only of these cannot be answered on its own. */
const FILLER = new Set(
  (
    "sieht damit genau genauer mehr erklären erklärt bedeutet mich mir mein meine meinen dazu " +
    "darüber dafür davon dabei hierzu heißt gilt gelten geregelt lange oft viele viel schnell " +
    "dauern bitte kannst kann du"
  )
    .split(/\s+/)
    .map(stem),
);

/** True when nothing but filler is left, e.g. "Und wie sieht es damit aus?". */
function isElliptical(question: string): boolean {
  return contentTerms(question).every((t) => FILLER.has(t));
}

/** First capitalised word after the sentence start, usually the noun the question is about. */
function subjectOf(question: string): string | undefined {
  const words = question.match(/\p{L}[\p{L}-]*/gu) ?? [];
  return words.slice(1).find((w) => /^\p{Lu}/u.test(w) && w.length > 3);
}

/**
 * Turns a topic-less follow-up ("Und wie sieht es damit aus?") into a standalone question by
 * naming the subject of the previous turn. This is a transparent heuristic for simple German follow-ups; with a real model a
 * "condense question" prompt is the usual replacement. Anything it is unsure about is returned
 * unchanged.
 */
export function condenseQuestion(question: string, history: readonly Turn[]): string {
  const last = history[history.length - 1];
  if (!last) return question;
  const subject = subjectOf(last.question);
  // Only questions without a topic of their own are rewritten. Adding the previous subject to a
  // question that already names its topic pulls retrieval towards the old topic.
  if (!subject || !isElliptical(question)) return question;
  const stripped = question.replace(LEADING_CONNECTIVE, "");
  return PRONOUN.test(stripped)
    ? stripped.replace(PRONOUN, `das ${subject}`)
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
    if (result.status === "ok") this.turns.push({ question, answer: result.answer });
    return result;
  }
}
