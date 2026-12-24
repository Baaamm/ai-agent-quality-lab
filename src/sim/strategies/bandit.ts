import { BudgetExhausted } from "../budget.js";
import type { Evaluation } from "../evaluate.js";
import { propose } from "../optimizer.js";
import { accepts, applyProposal } from "../runner.js";
import { meanOf, stdev } from "./common.js";
import type { Env, State } from "./env.js";

const MIN_PULLS = 2;
const MAX_PULLS = 6;
/** How many standard errors a gain must clear before the race calls it. */
const Z = 2;
/** Arms raced per cycle. Racing every proposal at once could spend the whole budget before any change is kept. */
const ARMS_PER_CYCLE = 3;

/**
 * Racing between the rule proposals. Every proposal is an arm. An arm is measured repeatedly until
 * its gain over the best configuration is clearly above the gate (keep) or clearly below (drop),
 * or until it has been pulled MAX_PULLS times. Arms that are kept are applied together and the
 * combination is measured again before it replaces the best configuration.
 *
 * Why: with a noisy judge, a single measurement accepts changes that only look good. Repeating
 * the measurement costs budget but stops the loop from fitting the noise. With no noise the
 * repeats are wasted, and the benchmark shows that cost.
 */
export async function bandit(env: Env, state: State): Promise<void> {
  const minGain = env.gate.minImprovement ?? 0.005;
  const rejected = new Set<string>();
  let incumbent: Evaluation[] = [state.best];

  const measure = async (
    label: string,
    config: Evaluation["config"],
    golden: Evaluation["golden"],
  ) => env.evaluate(label, config, golden);

  while (env.left() > 0) {
    const proposals = propose(state.best.findings, state.best.config, rejected).slice(
      0,
      ARMS_PER_CYCLE,
    );
    if (proposals.length === 0) {
      return;
    }
    env.stats.rounds += 1;

    try {
      while (incumbent.length < MIN_PULLS) {
        incumbent.push(await measure("bandit-incumbent", state.best.config, state.best.golden));
      }
    } catch (error) {
      if (error instanceof BudgetExhausted) {
        return;
      }
      throw error;
    }
    const base = meanOf(incumbent);
    const baseOverall = incumbent.map((e) => e.summary.overall);
    let exhausted = false;

    const kept: Array<{
      proposal: (typeof proposals)[number];
      samples: Evaluation[];
      gain: number;
    }> = [];
    for (const p of proposals) {
      if (exhausted) {
        break;
      }
      const next = applyProposal(state.best.config, state.best.golden, p, env.ctx);
      const samples: Evaluation[] = [];
      let call: "keep" | "drop" | undefined;
      while (call === undefined) {
        try {
          samples.push(await measure(`bandit-${p.id}`, next.config, next.golden));
        } catch (error) {
          if (!(error instanceof BudgetExhausted)) {
            throw error;
          }
          exhausted = true;
          // Too few samples to judge this arm; it is dropped without being marked as rejected.
          call = "drop";
          break;
        }
        const n = samples.length;
        if (n < MIN_PULLS) {
          continue;
        }
        const overall = samples.map((e) => e.summary.overall);
        const gain = overall.reduce((s, v) => s + v, 0) / n - base.summary.overall;
        const sd = Math.max(stdev(overall), stdev(baseOverall));
        const se = sd * Math.sqrt(1 / n + 1 / incumbent.length);
        if (gain - Z * se > minGain) {
          call = "keep";
        } else if (gain + Z * se < minGain) {
          call = "drop";
        } else if (n >= MAX_PULLS) {
          call = gain > minGain ? "keep" : "drop";
        }
      }
      if (samples.length === 0 || exhausted) {
        continue;
      }
      const mean = meanOf(samples);
      if (call === "keep" && accepts(base.summary, mean.summary, env.gate).ok) {
        kept.push({ proposal: p, samples, gain: mean.summary.overall - base.summary.overall });
      } else {
        rejected.add(p.id);
      }
    }
    if (kept.length === 0) {
      if (exhausted) {
        return;
      }
      continue;
    }

    kept.sort((a, b) => b.gain - a.gain);
    let config = state.best.config;
    let golden = state.best.golden;
    for (const k of kept) {
      ({ config, golden } = applyProposal(config, golden, k.proposal, env.ctx));
    }
    const combined: Evaluation[] = [];
    try {
      for (let i = 0; i < MIN_PULLS; i++) {
        combined.push(await measure("bandit-combined", config, golden));
      }
    } catch (error) {
      if (!(error instanceof BudgetExhausted)) {
        throw error;
      }
      exhausted = true;
    }
    if (exhausted && combined.length < MIN_PULLS) {
      // No budget left to check the combination: keep only the best single arm, already measured.
      const top = kept[0] as (typeof kept)[number];
      state.best = meanOf(top.samples);
      env.stats.accepted += 1;
      return;
    }
    const merged = meanOf(combined);
    if (accepts(base.summary, merged.summary, env.gate).ok) {
      state.best = merged;
      incumbent = combined;
      env.stats.accepted += kept.length;
    } else {
      // The arms interfere. Keep the single best one, whose samples are already in hand.
      const top = kept[0] as (typeof kept)[number];
      state.best = meanOf(top.samples);
      incumbent = top.samples;
      env.stats.accepted += 1;
      for (const k of kept.slice(1)) {
        rejected.add(k.proposal.id);
      }
    }
  }
}
