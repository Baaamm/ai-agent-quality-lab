import type { Case } from "../travelbot/evaluate.js";
import type { LabeledText, TrainingLabel } from "./types.js";

/**
 * What the last node of a case says about the intent of its message. A "clarify" node follows a
 * search or book intent whose details are missing; the cases only use it for searches.
 */
const INTENT_OF_STEP: Record<string, TrainingLabel> = {
  search: "search",
  clarify: "search",
  rules: "rules",
  propose: "book",
  other: "other",
};

/**
 * The test set is derived from the existing travel bot cases, so there is one source of truth.
 * Only single-message cases that start with the classification can be used. A follow-up such as
 * "2 people" or "yes" says nothing about the intent of a message on its own.
 */
export function deriveTestSet(cases: readonly Case[]): {
  examples: LabeledText[];
  skipped: number;
} {
  const examples: LabeledText[] = [];
  for (const testCase of cases) {
    const [first, second] = testCase.expect.path;
    const [text, ...followUps] = testCase.turns;
    const label = second ? INTENT_OF_STEP[second] : undefined;
    if (first === "classify" && text && followUps.length === 0 && label) {
      examples.push({ text, label });
    }
  }
  return { examples, skipped: cases.length - examples.length };
}
