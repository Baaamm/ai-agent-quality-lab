import { z } from "zod";
import { leaksIntoTest, removeDuplicates, splitStratified } from "../training/split.js";
import { type LabeledText, TRAINING_LABELS } from "../training/types.js";
import { isInjection } from "../travelbot/understand.js";

/** Few questions to learn from, many to pick the winner: a small pick set rewards memorising. */
const SELECT_SHARE = 0.8;
const SPLIT_SEED = 1;

export const LabeledQuestionsSchema = z.array(
  z.strictObject({ text: z.string().min(1), label: z.enum(TRAINING_LABELS) }),
);

export interface Pools {
  /** The writing model sees the mistakes on these. */
  learn: LabeledText[];
  /** These pick the best rewrite. The writing model never sees them. */
  select: LabeledText[];
}

/**
 * Splits the questions into the two pools of the optimizer. A question that (nearly) equals a
 * message of a test (end test or travel bot case) is left out, because tests judge the result.
 * Injection phrases are left out too: the bot never sends them to a model. Copies are removed.
 */
export function buildPools(questions: readonly LabeledText[], testTexts: readonly string[]): Pools {
  const usable = removeDuplicates(questions).kept.filter(
    ({ text }) => !isInjection(text) && !leaksIntoTest(text, testTexts),
  );
  const { train, validation } = splitStratified(usable, SELECT_SHARE, SPLIT_SEED);
  return { learn: train, select: validation };
}
