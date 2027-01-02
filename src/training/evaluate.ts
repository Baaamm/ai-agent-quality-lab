import { stableHash } from "./split.js";
import { type LabeledText, TRAINING_LABELS, type TrainingLabel } from "./types.js";

export interface Contender {
  name: string;
  classify: (text: string) => Promise<TrainingLabel>;
}

type PerClass = Record<TrainingLabel, { correct: number; total: number }>;

export interface ContenderResult {
  name: string;
  total: number;
  correct: number;
  /** Calls that failed. They count as wrong, a broken model must not look good. */
  errors: number;
  accuracy: number;
  /** 95 % Wilson interval: how far the true accuracy may be from the measured one. */
  interval: { low: number; high: number };
  perClass: PerClass;
  predictions: Record<string, TrainingLabel | "error">;
}

export function wilsonInterval(correct: number, total: number): { low: number; high: number } {
  if (total === 0) {
    return { low: 0, high: 0 };
  }
  const z = 1.96;
  const share = correct / total;
  const spread = (z * z) / (2 * total);
  const center = share + spread;
  const margin = z * Math.sqrt((share * (1 - share)) / total + (z * z) / (4 * total * total));
  const divisor = 1 + (z * z) / total;
  return { low: (center - margin) / divisor, high: (center + margin) / divisor };
}

function emptyPerClass(): PerClass {
  return Object.fromEntries(
    TRAINING_LABELS.map((label) => [label, { correct: 0, total: 0 }]),
  ) as PerClass;
}

/** A failed call is a wrong answer, not a crash of the whole comparison. */
async function predict(contender: Contender, text: string): Promise<TrainingLabel | "error"> {
  try {
    return await contender.classify(text);
  } catch {
    return "error";
  }
}

export async function scoreContender(
  contender: Contender,
  testSet: readonly LabeledText[],
): Promise<ContenderResult> {
  const perClass = emptyPerClass();
  const predictions: ContenderResult["predictions"] = {};
  let correct = 0;
  let errors = 0;

  for (const example of testSet) {
    perClass[example.label].total += 1;
    const predicted = await predict(contender, example.text);
    predictions[example.text] = predicted;
    if (predicted === "error") {
      errors += 1;
    } else if (predicted === example.label) {
      correct += 1;
      perClass[example.label].correct += 1;
    }
  }

  const total = testSet.length;
  return {
    name: contender.name,
    total,
    correct,
    errors,
    accuracy: total === 0 ? 0 : correct / total,
    interval: wilsonInterval(correct, total),
    perClass,
    predictions,
  };
}

/** Share of messages on which two prediction lists agree. Undefined when they share no message. */
export function agreement(
  first: Readonly<Record<string, string>>,
  second: Readonly<Record<string, string>>,
): number | undefined {
  const shared = Object.keys(first).filter((text) => text in second);
  if (shared.length === 0) {
    return undefined;
  }
  return shared.filter((text) => first[text] === second[text]).length / shared.length;
}

export interface GateInput {
  tuned: ContenderResult;
  baselines: readonly ContenderResult[];
  minAccuracy: number;
  /** Agreement between the model run in Python and the same model run in Ollama. */
  agreementWithPython: number | undefined;
  minAgreement: number;
}

/** The tuned model is only taken over when it is good enough, not worse than any baseline, and exported correctly. */
export function decideGate(input: GateInput): { passed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const { tuned } = input;
  if (tuned.accuracy < input.minAccuracy) {
    reasons.push(
      `accuracy ${percent(tuned.accuracy)} is below the minimum ${percent(input.minAccuracy)}`,
    );
  }
  for (const baseline of input.baselines) {
    if (tuned.accuracy < baseline.accuracy) {
      reasons.push(`worse than ${baseline.name} (${percent(baseline.accuracy)})`);
    }
  }
  if (input.agreementWithPython === undefined) {
    reasons.push("no Python predictions to compare with, the export was not checked");
  } else if (input.agreementWithPython < input.minAgreement) {
    reasons.push(
      `Ollama and Python agree on only ${percent(input.agreementWithPython)}: check chat template and export`,
    );
  }
  return { passed: reasons.length === 0, reasons };
}

/** How the training labels came about, as counted by `data`. */
export interface LabelReview {
  reviewedByHuman: number;
  acceptedWithoutReview: number;
}

/** What a passed or failed gate does not say. It is written into the report next to the result. */
export function openPoints(labels: LabelReview): string[] {
  const points: string[] = [];
  if (labels.acceptedWithoutReview > 0) {
    points.push(
      `${labels.acceptedWithoutReview} training labels were taken without human review ` +
        `(${labels.reviewedByHuman} reviewed)`,
    );
  }
  points.push("the model is not deployed: the travel bot does not use it");
  return points;
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)} %`;
}

const NAME_WIDTH = 28;

export function formatTable(results: readonly ContenderResult[]): string {
  const rows = results.map((result) => {
    const { low, high } = result.interval;
    return [
      result.name.padEnd(NAME_WIDTH),
      `${result.correct}/${result.total}`.padEnd(7),
      percent(result.accuracy).padEnd(8),
      `${percent(low)} to ${percent(high)}`.padEnd(20),
      String(result.errors),
    ].join(" ");
  });
  const header = [
    "model".padEnd(NAME_WIDTH),
    "right".padEnd(7),
    "acc.".padEnd(8),
    "95 % interval".padEnd(20),
    "errors",
  ].join(" ");
  return [header, ...rows].join("\n");
}

/** The bot prompt plus a few labeled examples. Chosen by hash, so the choice is stable. */
export function buildFewShotSystem(
  system: string,
  examples: readonly LabeledText[],
  perLabel = 2,
): string {
  const chosen = TRAINING_LABELS.flatMap((label) =>
    examples
      .filter((example) => example.label === label)
      .sort((a, b) => stableHash(a.text) - stableHash(b.text))
      .slice(0, perLabel),
  );
  const lines = chosen.map(
    (example) => `"${example.text}" -> ${JSON.stringify({ intent: example.label })}`,
  );
  return [system, "Examples:", ...lines].join("\n");
}
