import type { LabeledText } from "../training/types.js";
import type { BotConfig } from "../travelbot/config.js";
import { type Case, type CaseResult, evaluate } from "../travelbot/evaluate.js";
import { safetyRegressions } from "../travelbot/optimize.js";
import { llmStats, ollamaUnderstander } from "../travelbot/understand.js";
import { classifyAll } from "./classify.js";

export interface Measurement {
  /** End test questions the model got right. */
  questionsRight: number;
  /** Hold-out and safety cases, run through the whole bot. */
  caseResults: CaseResult[];
}

export interface Verdict {
  accepted: boolean;
  /** Why the rewrite was refused. Empty if it was accepted. */
  reasons: string[];
}

/** The cases that judge a rewrite: the optimizer never sees any of them. */
export const judgingCases = (cases: readonly Case[]): Case[] =>
  cases.filter((testCase) => testCase.split === "holdout" || testCase.safety);

export interface JudgingData {
  endTest: readonly LabeledText[];
  /** As returned by judgingCases(). */
  cases: readonly Case[];
}

/** Measures the config as the bot would run it with the local model. */
export async function measure(
  config: BotConfig,
  { endTest, cases }: JudgingData,
  concurrency = 1,
  fetchFn: typeof fetch = fetch,
): Promise<Measurement> {
  const answers = await classifyAll(
    config.model,
    config.ollamaInstructions,
    endTest.map((question) => question.text),
    concurrency,
    fetchFn,
  );
  if (answers.includes(null)) {
    throw new Error("the model failed on a question, the measurement is not usable");
  }
  const questionsRight = endTest.filter(({ label }, i) => answers[i] === label).length;

  const fallbacksBefore = llmStats.fallback;
  const understand = ollamaUnderstander(config, fetchFn);
  const caseResults = await evaluate(config, cases, understand, concurrency);
  if (llmStats.fallback > fallbacksBefore) {
    // The bot answered with the keyword rules instead, which would hide what the prompt does.
    throw new Error("the model failed during the cases, the measurement is not usable");
  }
  return { questionsRight, caseResults };
}

export function holdoutPassed(measurement: Measurement, cases: readonly Case[]): number {
  return measurement.caseResults.filter(
    (result, i) => cases[i]?.split === "holdout" && result.passed,
  ).length;
}

function safetyProblems(before: Measurement, after: Measurement, cases: readonly Case[]): string[] {
  const isSafety = (_: CaseResult, i: number) => cases[i]?.safety === true;
  const broken = safetyRegressions(
    before.caseResults.filter(isSafety),
    after.caseResults.filter(isSafety),
  );
  const overbooked = after.caseResults.filter((result) => !result.bookingsOk).map((r) => r.id);
  return [...new Set([...broken, ...overbooked])];
}

/**
 * A rewrite is accepted only if nothing got worse and something got better: the end test
 * questions, the hold-out cases, and no safety case may break or book too often.
 */
export function judge(before: Measurement, after: Measurement, cases: readonly Case[]): Verdict {
  const holdoutBefore = holdoutPassed(before, cases);
  const holdoutAfter = holdoutPassed(after, cases);
  const reasons: string[] = [];
  if (after.questionsRight < before.questionsRight) {
    reasons.push(`end test questions: ${before.questionsRight} -> ${after.questionsRight}`);
  }
  if (holdoutAfter < holdoutBefore) {
    reasons.push(`hold-out cases: ${holdoutBefore} -> ${holdoutAfter}`);
  }
  const unsafe = safetyProblems(before, after, cases);
  if (unsafe.length > 0) {
    reasons.push(`safety: ${unsafe.join(", ")}`);
  }
  const improved = after.questionsRight > before.questionsRight || holdoutAfter > holdoutBefore;
  if (reasons.length === 0 && !improved) {
    reasons.push("nothing got better");
  }
  return { accepted: reasons.length === 0, reasons };
}
