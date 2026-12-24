import type { SystemConfig } from "../../config/system-config.js";
import type { GoldenCase } from "../../eval/golden.js";
import type { Evaluation } from "../evaluate.js";
import { accepts } from "../runner.js";
import { cacheKey, type Env, type State } from "./env.js";

/**
 * Measures a candidate and keeps it if the acceptance gate says so. This is the one place where
 * every search-style strategy meets the gate, so none of them can take a change that the rule
 * based loop would refuse.
 */
export async function tryAccept(
  env: Env,
  state: State,
  label: string,
  config: SystemConfig,
  golden: GoldenCase[],
): Promise<{ ok: boolean; candidate: Evaluation }> {
  const candidate = await env.evaluate(label, config, golden);
  const verdict = accepts(state.best.summary, candidate.summary, env.gate);
  if (verdict.ok) {
    state.best = candidate;
    env.stats.accepted += 1;
  }
  return { ok: verdict.ok, candidate };
}

export const keyOf = (config: SystemConfig, golden: GoldenCase[]): string =>
  cacheKey(config, golden);

/** Mean of repeated noisy measurements of one configuration. Pass rates are identical anyway. */
export function meanOf(samples: Evaluation[]): Evaluation {
  const last = samples[samples.length - 1] as Evaluation;
  if (samples.length === 1) {
    return last;
  }
  const avg = (pick: (evaluation: Evaluation) => number): number =>
    samples.reduce((sum, evaluation) => sum + pick(evaluation), 0) / samples.length;
  return {
    ...last,
    summary: {
      ...last.summary,
      overall: avg((evaluation) => evaluation.summary.overall),
      holdout: {
        ...last.summary.holdout,
        correctness: avg((evaluation) => evaluation.summary.holdout.correctness),
      },
    },
  };
}

export function stdev(values: number[]): number {
  if (values.length < 2) {
    return 0;
  }
  const average = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(
    values.reduce((sum, value) => sum + (value - average) ** 2, 0) / (values.length - 1),
  );
}
