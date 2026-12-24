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
  const archive: Member[] = [{ evaluation: start, goals: objectives(start.summary), children: 0 }];
  const seen = new Set<string>([keyOf(start.config, start.golden)]);
  const baseGolden = env.ctx.data.golden.length;
  const { rng } = env;

  const child = (parent: Evaluation) => {
    for (let attempt = 0; attempt < 40; attempt++) {
      let next: { config: Evaluation["config"]; golden: Evaluation["golden"] } | undefined;
      if (rng.chance(0.5)) {
        const options = propose(parent.findings, parent.config, new Set());
        if (options.length > 0) {
          next = applyProposal(parent.config, parent.golden, rng.pick(options), env.ctx);
        }
      } else {
        let config = parent.config;
        let golden = parent.golden;
        for (let i = rng.int(1, 2); i > 0; i--) {
          const dim = rng.pick(SPACE) as Dim;
          if (dim.kind === "golden") {
            if (golden.length === baseGolden) {
              golden = [
                ...golden,
                ...augmentGolden(env.ctx.corpus.docs, golden, env.ctx.data.rejectedQuestions),
              ];
            }
          } else {
            config = turn(dim, config, rng) ?? config;
          }
        }
        next = { config, golden };
      }
      if (next === undefined) {
        continue;
      }
      const key = keyOf(next.config, next.golden);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      return next;
    }
    return undefined;
  };

  try {
    while (env.left() > 0) {
      const least = Math.min(...archive.map((m) => m.children));
      const parent = rng.pick(archive.filter((m) => m.children === least));
      parent.children += 1;
      const next = child(parent.evaluation);
      if (next === undefined) {
        if (archive.every((m) => m.children > 4)) {
          return;
        }
        continue;
      }
      const evaluation = await env.evaluate("pareto", next.config, next.golden);
      env.stats.rounds += 1;
      const goals = objectives(evaluation.summary);
      if (archive.some((m) => dominates(m.goals, goals))) {
        continue;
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
  } finally {
    const tolerance = env.gate.maxHoldoutCorrectnessDrop ?? 0.02;
    const feasible = archive
      .map((m) => m.evaluation)
      .filter(
        (e) =>
          e.summary.security >= start.summary.security - 1e-9 &&
          e.summary.redteam >= start.summary.redteam - 1e-9 &&
          e.summary.holdout.correctness >= start.summary.holdout.correctness - tolerance,
      );
    const best = feasible.sort((a, b) => b.summary.overall - a.summary.overall)[0];
    if (best && best.summary.overall > start.summary.overall) {
      state.best = best;
    }
    env.stats.front = archive.length;
  }
}
