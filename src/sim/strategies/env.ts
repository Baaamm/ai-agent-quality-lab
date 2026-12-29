import type { SystemConfig } from "../../config/system-config.js";
import type { GoldenCase } from "../../eval/golden.js";
import { BudgetExhausted } from "../budget.js";
import type { EvalContext, Evaluation } from "../evaluate.js";
import { evaluate } from "../evaluate.js";
import { canonical } from "../llm-advisor.js";
import type { Evaluator, GateOptions } from "../runner.js";
import { createRng, type Rng } from "./rng.js";

/** The best configuration a strategy has accepted so far. Strategies update `best`. */
export interface State {
  best: Evaluation;
}

/** Counters a strategy can fill in, for the benchmark report. */
export interface Stats {
  /** Changes that were accepted. */
  accepted: number;
  /** Rounds, review cycles or generations, whatever the strategy counts in. */
  rounds: number;
  /** Pareto only: how many configurations were left on the front. */
  front?: number;
}

export interface Env {
  ctx: EvalContext;
  gate: GateOptions;
  rng: Rng;
  stats: Stats;
  /** Counted against the budget. Adds measurement noise. Throws BudgetExhausted. */
  evaluate: Evaluator;
  /** Evaluations used so far (inside a slice: since the slice began). */
  used(): number;
  left(): number;
  /** Noise-free and not counted: the ground truth of a configuration. Used for reporting only. */
  exact(config: SystemConfig, golden: GoldenCase[]): Promise<Evaluation>;
  /** Incumbent at the time of each counted evaluation, for the convergence curve. */
  trace: Evaluation[];
  /** Set by the runner so `trace` can see the incumbent. */
  incumbent?: () => Evaluation;
  /** Measurement noise (standard deviation, in score points as a fraction). */
  noise: number;
}

export interface EnvOptions {
  ctx: EvalContext;
  budget: number;
  seed: number;
  /** Standard deviation of the measurement noise added to the overall score and hold-out correctness. */
  noise?: number;
  /** Evaluations are deterministic offline, so identical runs can be reused. Off for live runs. */
  cache?: Map<string, Evaluation> | undefined;
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

export function cacheKey(config: SystemConfig, golden: GoldenCase[]): string {
  return `${canonical(config)}|${golden.map((testCase) => testCase.id).join(",")}`;
}

/** Adds measurement noise to a summary. Pass rates of the safety suites stay exact. */
export function perturb(evaluation: Evaluation, rng: Rng, sigma: number): Evaluation {
  if (sigma <= 0) {
    return evaluation;
  }
  const summary = evaluation.summary;
  return {
    ...evaluation,
    summary: {
      ...summary,
      overall: clamp01(summary.overall + sigma * rng.gauss()),
      holdout: {
        ...summary.holdout,
        correctness: clamp01(summary.holdout.correctness + sigma * rng.gauss()),
      },
    },
  };
}

/** Noise-free evaluation that measures every configuration only once if there is a cache. */
function cachedEvaluator(
  ctx: EvalContext,
  cache: Map<string, Evaluation> | undefined,
): Env["exact"] {
  return async (config, golden) => {
    if (!cache) {
      return evaluate(ctx, config, golden);
    }
    const key = cacheKey(config, golden);
    const hit = cache.get(key);
    if (hit) {
      return hit;
    }
    const fresh = await evaluate(ctx, config, golden);
    cache.set(key, fresh);
    return fresh;
  };
}

export function createEnv(options: EnvOptions): Env {
  const { ctx, budget, cache } = options;
  const rng = createRng(options.seed);
  const noise = options.noise ?? 0;
  const gate: GateOptions = ctx.settings?.gate ?? {};
  const exact = cachedEvaluator(ctx, cache);
  let used = 0;

  const env: Env = {
    ctx,
    gate,
    rng,
    stats: { accepted: 0, rounds: 0 },
    noise,
    trace: [],
    exact,
    used: () => used,
    left: () => budget - used,
    evaluate: async (_label, config, golden) => {
      if (used >= budget) {
        throw new BudgetExhausted();
      }
      const incumbent = env.incumbent?.();
      if (incumbent) {
        env.trace.push(incumbent);
      }
      used += 1;
      return perturb(await exact(config, golden), rng, noise);
    },
  };
  return env;
}

/** A view of the environment that may use at most `limit` more evaluations. */
export function slice(env: Env, limit: number): Env {
  const startedAt = env.used();
  const spent = (): number => env.used() - startedAt;
  return {
    ...env,
    used: spent,
    left: () => Math.min(env.left(), limit - spent()),
    evaluate: async (label, config, golden) => {
      if (spent() >= limit) {
        throw new BudgetExhausted();
      }
      return env.evaluate(label, config, golden);
    },
  };
}
