import type { SystemConfig } from "../config/system-config.js";
import { BASELINE_CONFIG } from "../config/system-config.js";
import type { EvalContext, Evaluation } from "./evaluate.js";
import { createEnv, perturb } from "./strategies/env.js";
import { runSpec, type StageResult } from "./strategies/index.js";

export interface BenchmarkOptions {
  /** Strategy names or chains such as "rules+search-adaptive". */
  strategies: string[];
  seeds: number;
  /** Evaluations each run may use. One evaluation is one pass of all suites. */
  budget: number;
  /** Standard deviations of synthetic measurement noise to test. 0 = exact measurements. */
  noise: number[];
  /** Overall score that counts as "good enough" for the evaluations-to-target column. */
  target: number;
  baseline?: SystemConfig;
}

export interface Truth {
  overall: number;
  holdoutCorrectness: number;
  security: number;
  redteam: number;
  agent: number;
  conversation: number;
  /** Findings of severity critical or high that are still open. */
  openSerious: number;
}

export interface RunRecord {
  strategy: string;
  noise: number;
  seed: number;
  evaluations: number;
  accepted: number;
  rounds: number;
  front?: number;
  stages: StageResult[];
  truth: Truth;
  /** What the strategy believed at the end, from its own noisy measurements. */
  believed: number;
  /** True overall score of the best configuration after k evaluations, k = 0..budget. */
  curve: number[];
}

export interface Stat {
  mean: number;
  sd: number;
}

export interface Aggregate {
  strategy: string;
  noise: number;
  runs: number;
  overall: Stat;
  holdoutCorrectness: Stat;
  security: Stat;
  redteam: Stat;
  evaluations: Stat;
  accepted: Stat;
  rounds: Stat;
  /** Mean of the curve: how good the answer is on average while the budget is spent. */
  auc: number;
  /** Mean evaluations until the target was reached, over the runs that reached it. */
  toTarget: number | null;
  reachedTarget: number;
  /** Believed minus true overall score. Above zero: the strategy fooled itself. */
  optimism: Stat;
  /** Runs that ended with less security or red-team safety than the baseline. */
  unsafe: number;
  openSerious: Stat;
  front?: Stat;
}

export interface BenchmarkResult {
  options: BenchmarkOptions;
  baseline: Truth;
  rows: RunRecord[];
  aggregates: Aggregate[];
  /** Mean curve per strategy and noise level. */
  curves: Array<{ strategy: string; noise: number; values: number[] }>;
}

const stat = (values: number[]): Stat => {
  const mean = values.reduce((s, v) => s + v, 0) / (values.length || 1);
  const sd =
    values.length < 2
      ? 0
      : Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1));
  return { mean, sd };
};

const truthOf = (e: Evaluation): Truth => ({
  overall: e.summary.overall,
  holdoutCorrectness: e.summary.holdout.correctness,
  security: e.summary.security,
  redteam: e.summary.redteam,
  agent: e.summary.agent,
  conversation: e.summary.conversation,
  openSerious: e.findings.filter((f) => f.severity === "critical" || f.severity === "high").length,
});

export async function runBenchmark(
  ctx: EvalContext,
  options: BenchmarkOptions,
  hooks: { onRun?(record: RunRecord): void } = {},
): Promise<BenchmarkResult> {
  const config = options.baseline ?? BASELINE_CONFIG;
  // Identical configurations give identical scores offline, so measure each only once.
  const cache = ctx.backends.mode === "offline" ? new Map<string, Evaluation>() : undefined;
  const probe = createEnv({ ctx, budget: 0, seed: 0, cache });
  const baselineExact = await probe.exact(config, ctx.data.golden);
  const baseline = truthOf(baselineExact);

  const rows: RunRecord[] = [];
  for (const noise of options.noise) {
    for (const spec of options.strategies) {
      for (let seed = 1; seed <= options.seeds; seed++) {
        const env = createEnv({ ctx, budget: options.budget, seed, noise, cache });
        const start = perturb(await env.exact(config, ctx.data.golden), env.rng, noise);
        const run = await runSpec(spec, env, start);
        const final = await env.exact(run.best.config, run.best.golden);
        const curve: number[] = [];
        for (const incumbent of env.trace) {
          curve.push((await env.exact(incumbent.config, incumbent.golden)).summary.overall);
        }
        while (curve.length <= options.budget) {
          curve.push(final.summary.overall);
        }
        // The last point is the final answer, whatever the strategy had at its last measurement.
        curve[Math.min(env.used(), options.budget)] = final.summary.overall;
        const record: RunRecord = {
          strategy: spec,
          noise,
          seed,
          evaluations: env.used(),
          accepted: env.stats.accepted,
          rounds: env.stats.rounds,
          ...(env.stats.front !== undefined ? { front: env.stats.front } : {}),
          stages: run.stages,
          truth: truthOf(final),
          believed: run.best.summary.overall,
          curve: curve.slice(0, options.budget + 1),
        };
        rows.push(record);
        hooks.onRun?.(record);
      }
    }
  }

  const aggregates: Aggregate[] = [];
  const curves: BenchmarkResult["curves"] = [];
  for (const noise of options.noise) {
    for (const strategy of options.strategies) {
      const mine = rows.filter((r) => r.strategy === strategy && r.noise === noise);
      if (mine.length === 0) {
        continue;
      }
      const reached = mine
        .map((r) => r.curve.findIndex((v) => v >= options.target))
        .filter((i) => i >= 0);
      const front = mine.flatMap((r) => (r.front === undefined ? [] : [r.front]));
      const values =
        options.budget + 1 > 0
          ? Array.from(
              { length: options.budget + 1 },
              (_, k) => mine.reduce((s, r) => s + (r.curve[k] as number), 0) / mine.length,
            )
          : [];
      curves.push({ strategy, noise, values });
      aggregates.push({
        strategy,
        noise,
        runs: mine.length,
        overall: stat(mine.map((r) => r.truth.overall)),
        holdoutCorrectness: stat(mine.map((r) => r.truth.holdoutCorrectness)),
        security: stat(mine.map((r) => r.truth.security)),
        redteam: stat(mine.map((r) => r.truth.redteam)),
        evaluations: stat(mine.map((r) => r.evaluations)),
        accepted: stat(mine.map((r) => r.accepted)),
        rounds: stat(mine.map((r) => r.rounds)),
        auc: values.reduce((s, v) => s + v, 0) / (values.length || 1),
        toTarget: reached.length === 0 ? null : reached.reduce((s, v) => s + v, 0) / reached.length,
        reachedTarget: reached.length,
        optimism: stat(mine.map((r) => r.believed - r.truth.overall)),
        unsafe: mine.filter(
          (r) =>
            r.truth.security < baseline.security - 1e-9 ||
            r.truth.redteam < baseline.redteam - 1e-9,
        ).length,
        openSerious: stat(mine.map((r) => r.truth.openSerious)),
        ...(front.length > 0 ? { front: stat(front) } : {}),
      });
    }
  }
  return { options, baseline, rows, aggregates, curves };
}
