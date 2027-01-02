import type { ChatExample, LabeledText, Proposal, TrainingLabel } from "./types.js";
import { TRAINING_LABELS } from "./types.js";

const NEAR_DUPLICATE_THRESHOLD = 0.8;

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenSet(text: string): Set<string> {
  return new Set(normalize(text).split(" "));
}

/** Share of words two messages have in common: 1 means the same words, 0 means no word at all. */
export function similarity(a: string, b: string): number {
  const first = tokenSet(a);
  const second = tokenSet(b);
  const shared = [...first].filter((token) => second.has(token)).length;
  return shared / (first.size + second.size - shared);
}

/** A training message that equals or nearly equals a test message would make the test too easy. */
export function leaksIntoTest(text: string, testTexts: readonly string[]): boolean {
  return testTexts.some((testText) => similarity(text, testText) >= NEAR_DUPLICATE_THRESHOLD);
}

/** FNV-1a: a small, stable hash, so the split does not change between runs or machines. */
export function stableHash(value: string): number {
  let hash = 0x811c9dc5;
  for (const char of value) {
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  }
  return hash;
}

export interface Split {
  train: LabeledText[];
  validation: LabeledText[];
}

/** Every intent is split on its own, so the validation set has all intents in the same shares. */
export function splitStratified(
  examples: readonly LabeledText[],
  validationShare: number,
  seed: number,
): Split {
  const split: Split = { train: [], validation: [] };
  for (const label of TRAINING_LABELS) {
    const ofLabel = examples
      .filter((example) => example.label === label)
      .sort((a, b) => stableHash(`${seed}:${a.text}`) - stableHash(`${seed}:${b.text}`));
    const validationCount =
      ofLabel.length < 2 ? 0 : Math.max(1, Math.round(ofLabel.length * validationShare));
    split.validation.push(...ofLabel.slice(0, validationCount));
    split.train.push(...ofLabel.slice(validationCount));
  }
  return split;
}

export function toChatExample(system: string, example: LabeledText): ChatExample {
  return {
    messages: [
      { role: "system", content: system },
      { role: "user", content: example.text },
      // The same JSON the bot asks Ollama for, so training and use see the same answer shape.
      { role: "assistant", content: JSON.stringify({ intent: example.label }) },
    ],
  };
}

export interface DataReport {
  proposals: number;
  acceptedAutomatically: number;
  reviewedByHuman: number;
  acceptedWithoutReview: number;
  waitingForReview: number;
  droppedAsTestLeak: number;
  droppedAsDuplicate: number;
  droppedAsConflict: number;
  trainCount: Record<TrainingLabel, number>;
  validationCount: Record<TrainingLabel, number>;
  warnings: string[];
}

export interface DatasetInput {
  proposals: readonly Proposal[];
  reviewed: readonly LabeledText[];
  testTexts: readonly string[];
  /** Take the proposal as it is when a human has not looked at it yet. */
  acceptUnreviewed: boolean;
  validationShare: number;
  seed: number;
}

function countByLabel(examples: readonly LabeledText[]): Record<TrainingLabel, number> {
  const counts = Object.fromEntries(TRAINING_LABELS.map((label) => [label, 0])) as Record<
    TrainingLabel,
    number
  >;
  for (const example of examples) {
    counts[example.label] += 1;
  }
  return counts;
}

function warningsFor(train: Record<TrainingLabel, number>, total: number): string[] {
  return TRAINING_LABELS.filter((label) => train[label] < Math.max(5, total * 0.05)).map(
    (label) => `Intent "${label}" has only ${train[label]} training examples.`,
  );
}

/** Removes later copies of a message. A message with two different labels is removed completely. */
export function removeDuplicates(examples: readonly LabeledText[]): {
  kept: LabeledText[];
  duplicates: number;
  conflicts: number;
} {
  const labelsByText = new Map<string, Set<TrainingLabel>>();
  for (const example of examples) {
    const key = normalize(example.text);
    labelsByText.set(key, (labelsByText.get(key) ?? new Set()).add(example.label));
  }
  const seen = new Set<string>();
  const kept: LabeledText[] = [];
  let duplicates = 0;
  let conflicts = 0;
  for (const example of examples) {
    const key = normalize(example.text);
    if ((labelsByText.get(key)?.size ?? 0) > 1) {
      conflicts += 1;
    } else if (seen.has(key)) {
      duplicates += 1;
    } else {
      seen.add(key);
      kept.push(example);
    }
  }
  return { kept, duplicates, conflicts };
}

/** A human label wins, then an agreement of the voters. The rest waits unless it is accepted. */
function chooseLabels(input: DatasetInput) {
  const humanLabels = new Map(input.reviewed.map((item) => [normalize(item.text), item.label]));
  const usable: LabeledText[] = [];
  const counts = {
    acceptedAutomatically: 0,
    reviewedByHuman: 0,
    acceptedWithoutReview: 0,
    waitingForReview: 0,
  };

  for (const proposal of input.proposals) {
    const human = humanLabels.get(normalize(proposal.text));
    if (human) {
      counts.reviewedByHuman += 1;
      usable.push({ text: proposal.text, label: human });
    } else if (proposal.status === "auto") {
      counts.acceptedAutomatically += 1;
      usable.push({ text: proposal.text, label: proposal.label });
    } else if (input.acceptUnreviewed) {
      counts.acceptedWithoutReview += 1;
      usable.push({ text: proposal.text, label: proposal.label });
    } else {
      counts.waitingForReview += 1;
    }
  }
  return { usable, counts };
}

export function buildDataset(input: DatasetInput): { split: Split; report: DataReport } {
  const { usable, counts } = chooseLabels(input);
  const withoutLeaks = usable.filter((example) => !leaksIntoTest(example.text, input.testTexts));
  const { kept, duplicates, conflicts } = removeDuplicates(withoutLeaks);
  const split = splitStratified(kept, input.validationShare, input.seed);
  const trainCount = countByLabel(split.train);

  return {
    split,
    report: {
      proposals: input.proposals.length,
      ...counts,
      droppedAsTestLeak: usable.length - withoutLeaks.length,
      droppedAsDuplicate: duplicates,
      droppedAsConflict: conflicts,
      trainCount,
      validationCount: countByLabel(split.validation),
      warnings: warningsFor(trainCount, split.train.length),
    },
  };
}
