import { BudgetExhausted } from "../budget.js";
import type { Evaluation } from "../evaluate.js";
import { bandit } from "./bandit.js";
import { type Env, type State, slice } from "./env.js";
import { pareto } from "./pareto.js";
import { promptEvolve } from "./prompt-evolve.js";
import { searchStrategy } from "./search.js";
import { viaSimulate } from "./simulate-based.js";

export type Strategy = (env: Env, state: State) => Promise<void>;

export const STRATEGIES = {
  rules: {
    summary: "Fixed rule table: each finding maps to one change. The baseline of every comparison.",
    run: viaSimulate("rules"),
  },
  llm: {
    summary:
      "A model proposes the changes, the rules are the fallback. Offline: a scripted stand-in.",
    run: viaSimulate("llm"),
  },
  review: {
    summary: "The rules, but only two proposals per review cycle, as a person with limited time.",
    run: viaSimulate("review"),
  },
  search: {
    summary: "Random local search: turn one to three knobs, keep what the gate accepts.",
    run: searchStrategy(false),
  },
  "search-adaptive": {
    summary: "Local search that tries knobs more often after they helped.",
    run: searchStrategy(true),
  },
  "evolve-prompt": {
    summary: "(1+1) evolution of the prompt clauses, steered by the findings.",
    run: promptEvolve,
  },
  bandit: {
    summary: "Races the rule proposals with repeated measurements, for noisy judges.",
    run: bandit,
  },
  pareto: {
    summary:
      "Keeps every configuration no other one beats on quality, safety, agents and operations.",
    run: pareto,
  },
} as const satisfies Record<string, { summary: string; run: Strategy }>;

export type StrategyName = keyof typeof STRATEGIES;
export const STRATEGY_NAMES = Object.keys(STRATEGIES) as StrategyName[];

/** "rules+search-adaptive" is two strategies in a row. A single name is a chain of one. */
export function parseSpec(spec: string): StrategyName[] {
  const parts = spec
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length === 0) {
    throw new Error("Empty strategy");
  }
  for (const name of parts) {
    if (!(name in STRATEGIES)) {
      throw new Error(`Unknown strategy '${name}'. Known: ${STRATEGY_NAMES.join(", ")}`);
    }
  }
  return parts as StrategyName[];
}

export interface StageResult {
  strategy: StrategyName;
  evaluations: number;
  overallAfter: number;
}

export interface StrategyRun {
  best: Evaluation;
  stages: StageResult[];
}

/**
 * Runs a strategy or a chain on one environment. Each stage may use an equal share of what is
 * left, and what a stage does not use passes on to the next. A stage that runs out of budget
 * keeps what it had accepted.
 */
export async function runSpec(spec: string, env: Env, start: Evaluation): Promise<StrategyRun> {
  const names = parseSpec(spec);
  const state: State = { best: start };
  env.incumbent = () => state.best;
  const stages: StageResult[] = [];
  for (const [i, name] of names.entries()) {
    const limit = Math.floor(env.left() / (names.length - i));
    const before = env.used();
    try {
      await STRATEGIES[name].run(slice(env, limit), state);
    } catch (err) {
      if (!(err instanceof BudgetExhausted)) {
        throw err;
      }
    }
    stages.push({
      strategy: name,
      evaluations: env.used() - before,
      overallAfter: state.best.summary.overall,
    });
  }
  return { best: state.best, stages };
}
