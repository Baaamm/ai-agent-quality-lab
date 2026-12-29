import type { SystemConfig } from "../../config/system-config.js";
import type { GoldenCase } from "../../eval/golden.js";
import { mean } from "../../util/text.js";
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
  const average = (pick: (evaluation: Evaluation) => number): number => mean(samples.map(pick));
  return {
    ...last,
    summary: {
      ...last.summary,
      overall: average((evaluation) => evaluation.summary.overall),
      holdout: {
        ...last.summary.holdout,
        correctness: average((evaluation) => evaluation.summary.holdout.correctness),
      },
    },
  };
}
