import { mean, stdev } from "../../util/text.js";
import { BudgetExhausted } from "../budget.js";
import type { Evaluation } from "../evaluate.js";
import { propose } from "../optimizer.js";
import { accepts, applyProposal, DEFAULT_MIN_IMPROVEMENT } from "../runner.js";
import { meanOf } from "./common.js";
import type { Env, State } from "./env.js";

const MIN_PULLS = 2;
const MAX_PULLS = 6;
/** How many standard errors a gain must clear before the race calls it. */
const REQUIRED_STANDARD_ERRORS = 2;
/** Arms raced per cycle. Racing every proposal at once could spend the whole budget before any change is kept. */
const ARMS_PER_CYCLE = 3;

type Proposal = ReturnType<typeof propose>[number];
type Candidate = { config: Evaluation["config"]; golden: Evaluation["golden"] };

interface Arm {
  proposal: Proposal;
  samples: Evaluation[];
  gain: number;
}

interface Race {
  env: Env;
  state: State;
  rejected: Set<string>;
  /** Measurements of the best configuration so far. */
  incumbent: Evaluation[];
  /** The budget ran out during this cycle. */
  exhausted: boolean;
}

const minGainOf = (env: Env): number => env.gate.minImprovement ?? DEFAULT_MIN_IMPROVEMENT;

/** One measurement, or nothing if the budget is used up. */
async function tryMeasure(
  race: Race,
  label: string,
  { config, golden }: Candidate,
): Promise<Evaluation | undefined> {
  try {
    return await race.env.evaluate(label, config, golden);
  } catch (error) {
    if (!(error instanceof BudgetExhausted)) {
      throw error;
    }
    race.exhausted = true;
    return undefined;
  }
}

/** Keep, drop, or not clear yet (measure again). */
function judgeArm(race: Race, samples: Evaluation[]): "keep" | "drop" | undefined {
  const count = samples.length;
  if (count < MIN_PULLS) {
    return undefined;
  }
  const minGain = minGainOf(race.env);
  const overall = samples.map((sample) => sample.summary.overall);
  const baseOverall = race.incumbent.map((sample) => sample.summary.overall);
  const gain = mean(overall) - meanOf(race.incumbent).summary.overall;
  const deviation = Math.max(stdev(overall), stdev(baseOverall));
  const standardError = deviation * Math.sqrt(1 / count + 1 / race.incumbent.length);
  if (gain - REQUIRED_STANDARD_ERRORS * standardError > minGain) {
    return "keep";
  }
  if (gain + REQUIRED_STANDARD_ERRORS * standardError < minGain) {
    return "drop";
  }
  if (count >= MAX_PULLS) {
    return gain > minGain ? "keep" : "drop";
  }
  return undefined;
}

/** Measures one proposal until it is clearly better or clearly not. */
async function pullArm(race: Race, proposal: Proposal): Promise<Arm | undefined> {
  const { env, state } = race;
  const next = applyProposal(state.best.config, state.best.golden, proposal, env.ctx);
  const samples: Evaluation[] = [];
  let decision: "keep" | "drop" | undefined;
  while (decision === undefined) {
    const sample = await tryMeasure(race, `bandit-${proposal.id}`, next);
    // Too few samples to judge this arm; it is dropped without being marked as rejected.
    if (!sample) {
      return undefined;
    }
    samples.push(sample);
    decision = judgeArm(race, samples);
  }
  const base = meanOf(race.incumbent);
  const measured = meanOf(samples);
  if (decision === "keep" && accepts(base.summary, measured.summary, env.gate).ok) {
    return { proposal, samples, gain: measured.summary.overall - base.summary.overall };
  }
  race.rejected.add(proposal.id);
  return undefined;
}

async function raceArms(race: Race, proposals: Proposal[]): Promise<Arm[]> {
  const kept: Arm[] = [];
  for (const proposal of proposals) {
    if (race.exhausted) {
      break;
    }
    const arm = await pullArm(race, proposal);
    if (arm) {
      kept.push(arm);
    }
  }
  return kept.sort((first, second) => second.gain - first.gain);
}

/** Keeps only the best single arm, whose samples are already in hand. */
function adoptBest(race: Race, top: Arm): void {
  race.state.best = meanOf(top.samples);
  race.env.stats.accepted += 1;
}

/** The best configuration so far with every kept change applied on top. */
function combine(race: Race, kept: Arm[]): Candidate {
  let combination: Candidate = {
    config: race.state.best.config,
    golden: race.state.best.golden,
  };
  for (const arm of kept) {
    combination = applyProposal(combination.config, combination.golden, arm.proposal, race.env.ctx);
  }
  return combination;
}

/** Fewer than MIN_PULLS samples if the budget runs out or a measurement fails. */
async function sampleCombination(race: Race, combination: Candidate): Promise<Evaluation[]> {
  const samples: Evaluation[] = [];
  for (let pull = 0; pull < MIN_PULLS; pull++) {
    const sample = await tryMeasure(race, "bandit-combined", combination);
    if (!sample) {
      break;
    }
    samples.push(sample);
  }
  return samples;
}

/** Applies all kept arms together and measures the combination before taking it. */
async function adoptCombination(race: Race, kept: Arm[]): Promise<void> {
  const { env, state } = race;
  const top = kept[0] as Arm;
  const samples = await sampleCombination(race, combine(race, kept));
  if (race.exhausted && samples.length < MIN_PULLS) {
    // No budget left to check the combination.
    adoptBest(race, top);
    return;
  }

  const base = meanOf(race.incumbent);
  const merged = meanOf(samples);
  if (accepts(base.summary, merged.summary, env.gate).ok) {
    state.best = merged;
    race.incumbent = samples;
    env.stats.accepted += kept.length;
    return;
  }
  // The arms interfere.
  adoptBest(race, top);
  race.incumbent = top.samples;
  for (const arm of kept.slice(1)) {
    race.rejected.add(arm.proposal.id);
  }
}

/** Measures the best configuration often enough to compare against it. False: no budget left. */
async function measureIncumbent(race: Race): Promise<boolean> {
  while (race.incumbent.length < MIN_PULLS) {
    const sample = await tryMeasure(race, "bandit-incumbent", race.state.best);
    if (!sample) {
      return false;
    }
    race.incumbent.push(sample);
  }
  return true;
}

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
  const race: Race = {
    env,
    state,
    rejected: new Set(),
    incumbent: [state.best],
    exhausted: false,
  };

  while (env.left() > 0) {
    const proposals = propose(state.best.findings, state.best.config, race.rejected).slice(
      0,
      ARMS_PER_CYCLE,
    );
    if (proposals.length === 0) {
      return;
    }
    env.stats.rounds += 1;
    race.exhausted = false;
    if (!(await measureIncumbent(race))) {
      return;
    }

    const kept = await raceArms(race, proposals);
    if (kept.length > 0) {
      await adoptCombination(race, kept);
    } else if (race.exhausted) {
      return;
    }
  }
}
