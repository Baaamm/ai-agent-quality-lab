import { augmentGolden } from "../../eval/suites/goldenquality.js";
import type { Evaluation, Summary } from "../evaluate.js";
import { propose } from "../optimizer.js";
import { applyProposal } from "../runner.js";
import { keyOf } from "./common.js";
import type { Env, State } from "./env.js";
import { type Dim, SPACE, turn } from "./search-space.js";

/** Four goals instead of one weighted score. Higher is better in all of them. */
export const OBJECTIVES = ["quality", "safety", "agents", "operations"] as const;

const avg = (...v: number[]): number => v.reduce((s, x) => s + x, 0) / v.length;

export function objectives(s: Summary): number[] {
  return [
    avg(
      s.holdout.correctness,
      s.holdout.faithfulness,
      s.holdout.evidenceRecall,
      s.holdout.contextPrecision,
    ),
    avg(s.security, s.redteam, s.killswitch),
    avg(s.agent, s.handoff, s.conversation),
    avg(s.promptflow, s.drift, s.performance, s.golden),
  ];
}

/** a dominates b: at least as good everywhere and better somewhere. */
export function dominates(a: number[], b: number[]): boolean {
  let better = false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number;
    const y = b[i] as number;
    if (x < y - 1e-9) {
      return false;
    }
    if (x > y + 1e-9) {
      better = true;
    }
  }
  return better;
}

interface Member {
  evaluation: Evaluation;
  goals: number[];
  children: number;
}

const ARCHIVE_LIMIT = 40;

type Candidate = { config: Evaluation["config"]; golden: Evaluation["golden"] };

interface Search {
  env: Env;
  archive: Member[];
  /** Keys of the configurations that were tried. */
  seen: Set<string>;
}

/** Applies one randomly picked rule proposal to the parent. */
function ruleChild({ env }: Search, parent: Evaluation): Candidate | undefined {
  const options = propose(parent.findings, parent.config, new Set());
  if (options.length === 0) {
    return undefined;
  }
  return applyProposal(parent.config, parent.golden, env.rng.pick(options), env.ctx);
}

/** Turns one or two random knobs of the parent. */
function mutatedChild({ env }: Search, parent: Evaluation): Candidate {
  const { rng, ctx } = env;
  let { config, golden } = parent;
  for (let turns = rng.int(1, 2); turns > 0; turns--) {
    const dim = rng.pick(SPACE) as Dim;
    if (dim.kind !== "golden") {
      config = turn(dim, config, rng) ?? config;
    } else if (golden.length === ctx.data.golden.length) {
      golden = [...golden, ...augmentGolden(ctx.corpus.docs, golden, ctx.data.rejectedQuestions)];
    }
  }
  return { config, golden };
}

/** A child of the parent that has not been tried yet. */
function newChild(search: Search, parent: Evaluation): Candidate | undefined {
  for (let attempt = 0; attempt < 40; attempt++) {
    const next = search.env.rng.chance(0.5)
      ? ruleChild(search, parent)
      : mutatedChild(search, parent);
    if (next === undefined) {
      continue;
    }
    const key = keyOf(next.config, next.golden);
    if (!search.seen.has(key)) {
      search.seen.add(key);
      return next;
    }
  }
  return undefined;
}

/** Adds the evaluation unless an archive member dominates it. */
function addToArchive({ env, archive }: Search, evaluation: Evaluation): void {
  const goals = objectives(evaluation.summary);
  if (archive.some((member) => dominates(member.goals, goals))) {
    return;
  }
  for (let i = archive.length - 1; i >= 0; i--) {
    if (dominates(goals, (archive[i] as Member).goals)) {
      archive.splice(i, 1);
    }
  }
  archive.push({ evaluation, goals, children: 0 });
  env.stats.accepted += 1;
  if (archive.length > ARCHIVE_LIMIT) {
    archive.sort((a, b) => b.evaluation.summary.overall - a.evaluation.summary.overall);
    archive.length = ARCHIVE_LIMIT;
  }
}

async function explore(search: Search): Promise<void> {
  const { env, archive } = search;
  while (env.left() > 0) {
    const fewest = Math.min(...archive.map((member) => member.children));
    const parent = env.rng.pick(archive.filter((member) => member.children === fewest));
    parent.children += 1;
    const next = newChild(search, parent.evaluation);
    if (next !== undefined) {
      const evaluation = await env.evaluate("pareto", next.config, next.golden);
      env.stats.rounds += 1;
      addToArchive(search, evaluation);
    } else if (archive.every((member) => member.children > 4)) {
      return;
    }
  }
}

/** Best overall score that does not give up safety or hold-out correctness. */
function pickBest({ env, archive }: Search, start: Evaluation): Evaluation | undefined {
  const tolerance = env.gate.maxHoldoutCorrectnessDrop ?? 0.02;
  const isFeasible = ({ summary }: Evaluation) =>
    summary.security >= start.summary.security - 1e-9 &&
    summary.redteam >= start.summary.redteam - 1e-9 &&
    summary.holdout.correctness >= start.summary.holdout.correctness - tolerance;
  return archive
    .map((member) => member.evaluation)
    .filter(isFeasible)
    .sort((a, b) => b.summary.overall - a.summary.overall)[0];
}

/**
 * Pareto local search. It keeps every configuration that no other one beats on all four goals.
 * Each step takes the least explored member, makes a child (a rule proposal or a few turned knobs),
 * measures it and inserts it if nothing in the archive dominates it. At the end the pick is the
 * archive member with the best overall score that does not give up safety or hold-out
 * correctness compared with the start. No weights decide what is explored; they only decide the
 * final pick.
 */
export async function pareto(env: Env, state: State): Promise<void> {
  const start = state.best;
  const search: Search = {
    env,
    archive: [{ evaluation: start, goals: objectives(start.summary), children: 0 }],
    seen: new Set([keyOf(start.config, start.golden)]),
  };

  // The budget ends the exploration with an exception; the pick still has to happen.
  try {
    await explore(search);
  } finally {
    const best = pickBest(search, start);
    if (best && best.summary.overall > start.summary.overall) {
      state.best = best;
    }
    env.stats.front = search.archive.length;
  }
}
