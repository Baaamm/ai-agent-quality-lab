import { BASELINE_CONFIG, type SystemConfig } from "../config/system-config.js";
import type { EvalContext, Evaluation } from "./evaluate.js";
import { createEnv, type Env, perturb } from "./strategies/env.js";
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

const average = (values: number[]): number =>
  values.reduce((sum, value) => sum + value, 0) / (values.length || 1);

const stat = (values: number[]): Stat => {
  const mean = average(values);
  const squares = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  const deviation = values.length < 2 ? 0 : Math.sqrt(squares / (values.length - 1));
  return { mean, sd: deviation };
};

const truthOf = (evaluation: Evaluation): Truth => ({
  overall: evaluation.summary.overall,
  holdoutCorrectness: evaluation.summary.holdout.correctness,
  security: evaluation.summary.security,
  redteam: evaluation.summary.redteam,
  agent: evaluation.summary.agent,
  conversation: evaluation.summary.conversation,
  openSerious: evaluation.findings.filter(
    (finding) => finding.severity === "critical" || finding.severity === "high",
  ).length,
});

/** What every run of one benchmark shares. */
interface Setup {
  ctx: EvalContext;
  options: BenchmarkOptions;
  config: SystemConfig;
  cache: Map<string, Evaluation> | undefined;
}

interface Cell {
  strategy: string;
  noise: number;
  seed: number;
}

/** True score of the incumbent after each evaluation of the budget. */
async function convergenceCurve(env: Env, final: Evaluation, budget: number): Promise<number[]> {
  const curve: number[] = [];
  for (const incumbent of env.trace) {
    curve.push((await env.exact(incumbent.config, incumbent.golden)).summary.overall);
  }
  while (curve.length <= budget) {
    curve.push(final.summary.overall);
  }
  // The last point is the final answer, whatever the strategy had at its last measurement.
  curve[Math.min(env.used(), budget)] = final.summary.overall;
  return curve.slice(0, budget + 1);
}

/** One strategy, one noise level, one seed. */
async function runOnce(setup: Setup, { strategy, noise, seed }: Cell): Promise<RunRecord> {
  const { ctx, options, config, cache } = setup;
  const env = createEnv({ ctx, budget: options.budget, seed, noise, cache });
  const start = perturb(await env.exact(config, ctx.data.golden), env.rng, noise);
  const run = await runSpec(strategy, env, start);
  const final = await env.exact(run.best.config, run.best.golden);
  const curve = await convergenceCurve(env, final, options.budget);
  return {
    strategy,
    noise,
    seed,
    evaluations: env.used(),
    accepted: env.stats.accepted,
    rounds: env.stats.rounds,
    ...(env.stats.front !== undefined ? { front: env.stats.front } : {}),
    stages: run.stages,
    truth: truthOf(final),
    believed: run.best.summary.overall,
    curve,
  };
}

function meanCurve(runs: RunRecord[], budget: number): number[] {
  return Array.from({ length: Math.max(0, budget + 1) }, (_, step) =>
    average(runs.map((run) => run.curve[step] as number)),
  );
}

interface Summarized {
  cell: { strategy: string; noise: number };
  runs: RunRecord[];
  curve: number[];
  baseline: Truth;
  target: number;
}

/** Condenses all seeds of one strategy at one noise level. */
function aggregate({ cell, runs, curve, baseline, target }: Summarized): Aggregate {
  const statOf = (pick: (run: RunRecord) => number): Stat => stat(runs.map(pick));
  const reached = runs
    .map((run) => run.curve.findIndex((score) => score >= target))
    .filter((step) => step >= 0);
  const front = runs.flatMap((run) => (run.front === undefined ? [] : [run.front]));
  const isUnsafe = (run: RunRecord) =>
    run.truth.security < baseline.security - 1e-9 || run.truth.redteam < baseline.redteam - 1e-9;

  return {
    ...cell,
    runs: runs.length,
    overall: statOf((run) => run.truth.overall),
    holdoutCorrectness: statOf((run) => run.truth.holdoutCorrectness),
    security: statOf((run) => run.truth.security),
    redteam: statOf((run) => run.truth.redteam),
    evaluations: statOf((run) => run.evaluations),
    accepted: statOf((run) => run.accepted),
    rounds: statOf((run) => run.rounds),
    auc: average(curve),
    toTarget: reached.length === 0 ? null : average(reached),
    reachedTarget: reached.length,
    optimism: statOf((run) => run.believed - run.truth.overall),
    unsafe: runs.filter(isUnsafe).length,
    openSerious: statOf((run) => run.truth.openSerious),
    ...(front.length > 0 ? { front: stat(front) } : {}),
  };
}

function summarizeRuns(rows: RunRecord[], options: BenchmarkOptions, baseline: Truth) {
  const aggregates: Aggregate[] = [];
  const curves: BenchmarkResult["curves"] = [];
  for (const noise of options.noise) {
    for (const strategy of options.strategies) {
      const runs = rows.filter((row) => row.strategy === strategy && row.noise === noise);
      if (runs.length === 0) {
        continue;
      }
      const cell = { strategy, noise };
      const values = meanCurve(runs, options.budget);
      curves.push({ ...cell, values });
      aggregates.push(aggregate({ cell, runs, curve: values, baseline, target: options.target }));
    }
  }
  return { aggregates, curves };
}

function cellsOf({ noise, strategies, seeds }: BenchmarkOptions): Cell[] {
  const seedNumbers = Array.from({ length: seeds }, (_, index) => index + 1);
  return noise.flatMap((level) =>
    strategies.flatMap((strategy) => seedNumbers.map((seed) => ({ strategy, noise: level, seed }))),
  );
}

export async function runBenchmark(
  ctx: EvalContext,
  options: BenchmarkOptions,
  hooks: { onRun?(record: RunRecord): void } = {},
): Promise<BenchmarkResult> {
  const config = options.baseline ?? BASELINE_CONFIG;
  // Identical configurations give identical scores offline, so measure each only once.
  const cache = ctx.backends.mode === "offline" ? new Map<string, Evaluation>() : undefined;
  const probe = createEnv({ ctx, budget: 0, seed: 0, cache });
  const baseline = truthOf(await probe.exact(config, ctx.data.golden));

  const rows: RunRecord[] = [];
  for (const cell of cellsOf(options)) {
    const record = await runOnce({ ctx, options, config, cache }, cell);
    rows.push(record);
    hooks.onRun?.(record);
  }
  return { options, baseline, rows, ...summarizeRuns(rows, options, baseline) };
}
