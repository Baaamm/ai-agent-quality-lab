/**
 * How sure is the local model about an intent? Measurement only: the bot does not use this yet.
 * The confidence is the probability of the tokens that spell the intent in the model's answer.
 */
import {
  type OllamaIntent,
  type OllamaTarget,
  parseOllamaIntent,
  requestOllamaIntent,
  type TokenLogprob,
} from "./understand.js";

export interface LabeledQuestion {
  text: string;
  label: string;
}

export interface Measured {
  text: string;
  label: string;
  intent: OllamaIntent;
  /** Between 0 and 1, undefined if the model server sent no token probabilities. */
  confidence: number | undefined;
  milliseconds: number;
}

/** The rest of the answer is fixed by the JSON schema, so only the tokens of the value count. */
export function valueConfidence(
  tokens: readonly TokenLogprob[],
  value: string,
): number | undefined {
  const answer = tokens.map((part) => part.token).join("");
  const valueStart = answer.lastIndexOf(value);
  if (valueStart < 0) {
    return undefined;
  }
  const valueEnd = valueStart + value.length;
  let tokenStart = 0;
  let logprobSum = 0;
  for (const { token, logprob } of tokens) {
    const tokenEnd = tokenStart + token.length;
    if (tokenEnd > valueStart && tokenStart < valueEnd) {
      logprobSum += logprob;
    }
    tokenStart = tokenEnd;
  }
  return Math.exp(logprobSum);
}

export async function measureQuestion(
  target: OllamaTarget,
  question: LabeledQuestion,
  fetchFn: typeof fetch = fetch,
): Promise<Measured> {
  const startedAt = performance.now();
  const reply = await requestOllamaIntent(target, question.text, fetchFn, true);
  const milliseconds = performance.now() - startedAt;
  const intent = parseOllamaIntent(reply);
  const confidence = valueConfidence(reply.logprobs ?? [], intent);
  return { ...question, intent, confidence, milliseconds };
}

/** What would happen if every answer below the threshold went to a larger model. */
export function atThreshold(results: readonly Measured[], threshold: number) {
  const escalated = results.filter((result) => (result.confidence ?? 0) < threshold);
  const wrongButKept = results.filter(
    (result) => (result.confidence ?? 0) >= threshold && result.intent !== result.label,
  );
  return { threshold, escalated: escalated.length, wrongButKept: wrongButKept.length };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((first, second) => first - second);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

const THRESHOLDS = [0.5, 0.7, 0.9, 0.95, 0.99];

/** A Markdown report: one row per question, then the effect of several thresholds. */
export function formatConfidenceReport(model: string, results: readonly Measured[]): string {
  const right = results.filter((result) => result.intent === result.label).length;
  const rows = results.map((result) => {
    const verdict = result.intent === result.label ? "yes" : "**no**";
    const confidence = result.confidence?.toFixed(3) ?? "n/a";
    return `| ${result.text} | ${result.label} | ${result.intent} | ${verdict} | ${confidence} | ${result.milliseconds.toFixed(0)} |`;
  });
  const thresholdRows = THRESHOLDS.map((threshold) => {
    const effect = atThreshold(results, threshold);
    return `| ${threshold} | ${effect.escalated} | ${effect.wrongButKept} |`;
  });
  return [
    `## Intent confidence: ${model}`,
    "",
    `Right: ${right} of ${results.length}. Median time: ${median(results.map((result) => result.milliseconds)).toFixed(0)} ms.`,
    "",
    "| Threshold | Sent to a larger model | Wrong answers kept |",
    "|---:|---:|---:|",
    ...thresholdRows,
    "",
    "| Question | Expected | Answer | Right | Confidence | ms |",
    "|---|---|---|---|---:|---:|",
    ...rows,
  ].join("\n");
}
