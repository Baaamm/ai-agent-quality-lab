import { augmentGolden } from "../../eval/suites/goldenquality.js";
import { mean } from "../../util/text.js";
import type { Evaluation, Summary } from "../evaluate.js";
import { propose } from "../optimizer.js";
import { applyProposal, DEFAULT_HOLDOUT_TOLERANCE } from "../runner.js";
import { keyOf } from "./common.js";
import type { Env, State } from "./env.js";
import { type Dim, SPACE, turn } from "./search-space.js";

/** Four goals instead of one weighted score: quality, safety, agents and operations. */
function objectives(summary: Summary): number[] {
  const { holdout } = summary;
  return [
    mean([
      holdout.correctness,
      holdout.faithfulness,
      holdout.evidenceRecall,
      holdout.contextPrecision,
    ]),
    mean([summary.security, summary.redteam, summary.killswitch]),
    mean([summary.agent, summary.handoff, summary.conversation]),
    mean([summary.promptflow, summary.drift, summary.performance, summary.golden]),
  ];
}

/** a dominates b: at least as good everywhere and better somewhere. */
export function dominates(left: number[], right: number[]): boolean {
  let better = false;
  for (let goal = 0; goal < left.length; goal++) {
    const own = left[goal] as number;
    const other = right[goal] as number;
    if (own < other - 1e-9) {
      return false;
    }
    if (own > other + 1e-9) {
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
/** How often to look for an untried child before giving up on a parent. */
const CHILD_ATTEMPTS = 40;
/** After this many children per member without a new one, the search is over. */
const CHILDREN_UNTIL_DONE = 4;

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
  for (let attempt = 0; attempt < CHILD_ATTEMPTS; attempt++) {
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
  for (let index = archive.length - 1; index >= 0; index--) {
    if (dominates(goals, (archive[index] as Member).goals)) {
      archive.splice(index, 1);
    }
  }
  archive.push({ evaluation, goals, children: 0 });
  env.stats.accepted += 1;
  if (archive.length > ARCHIVE_LIMIT) {
    archive.sort(
      (first, second) => second.evaluation.summary.overall - first.evaluation.summary.overall,
    );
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
    } else if (archive.every((member) => member.children > CHILDREN_UNTIL_DONE)) {
      return;
    }
  }
}

/** Best overall score that does not give up safety or hold-out correctness. */
function pickBest({ env, archive }: Search, start: Evaluation): Evaluation | undefined {
  const tolerance = env.gate.maxHoldoutCorrectnessDrop ?? DEFAULT_HOLDOUT_TOLERANCE;
  const isFeasible = ({ summary }: Evaluation) =>
    summary.security >= start.summary.security - 1e-9 &&
    summary.redteam >= start.summary.redteam - 1e-9 &&
    summary.holdout.correctness >= start.summary.holdout.correctness - tolerance;
  return archive
    .map((member) => member.evaluation)
    .filter(isFeasible)
    .sort((first, second) => second.summary.overall - first.summary.overall)[0];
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
