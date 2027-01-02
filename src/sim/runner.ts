import { DEFAULT_SETTINGS, type LabSettings } from "../config/lab-settings.js";
import { applyPatch, type SystemConfig } from "../config/system-config.js";
import type { GoldenCase } from "../eval/golden.js";
import { augmentGolden } from "../eval/suites/goldenquality.js";
import type { ChatClient } from "../llm/types.js";
import { BudgetExhausted } from "./budget.js";
import { type EvalContext, type Evaluation, evaluate, type Summary } from "./evaluate.js";
import { askAdvisor, historyFromRounds } from "./llm-advisor.js";
import { AREA_ORDER, type Area, areaOf, isBlocked, type Proposal, propose } from "./optimizer.js";

export interface Decision {
  proposal: Proposal;
  mode: "batch" | "individual";
  accepted: boolean;
  reason: string;
}

/** Who produced the proposals of a round. */
export type RoundSource = "rules" | "llm" | "rules-fallback";

export interface RoundRecord {
  round: number;
  area: Area;
  source: RoundSource;
  /** What the advisor model proposed that was dropped, or why the rules took over. */
  advisorNotes: string[];
  before: Summary;
  after: Summary;
  decisions: Decision[];
}

export interface SimulationResult {
  baseline: Evaluation;
  final: Evaluation;
  rounds: RoundRecord[];
  evaluations: number;
  /** Calls to the advisor model (0 with strategy "rules"). */
  advisorCalls: number;
}

/** Everything that belongs to one finished round, handed to `onRound`. */
export interface RoundInfo {
  record: RoundRecord;
  before: Evaluation;
  after: Evaluation;
}

export interface SimulationHooks {
  /** Wraps one evaluation, e.g. to group Langfuse traces into a session. */
  around?<T>(label: string, fn: () => Promise<T>): Promise<T>;
  onEvaluation?(label: string, evaluation: Evaluation): Promise<void> | void;
  /** Called once per finished round, before the next one starts. */
  onRound?(info: RoundInfo): Promise<void> | void;
}

/** Defaults of the gate. Smaller gains are noise and not worth the added complexity. */
export const DEFAULT_MIN_IMPROVEMENT = 0.005;
export const DEFAULT_HOLDOUT_TOLERANCE = 0.02;

/** Suite scores in the summary that the gate can protect with a largest tolerated drop. */
const GUARDED_SUITES = [
  "agent",
  "handoff",
  "conversation",
  "killswitch",
  "drift",
  "promptflow",
  "performance",
] as const;
export type GuardedSuite = (typeof GUARDED_SUITES)[number];

export interface GateOptions {
  minImprovement?: number;
  maxHoldoutCorrectnessDrop?: number;
  /** Largest tolerated drop per suite. A suite that is not listed is only judged through the overall score. */
  maxSuiteDrop?: Partial<Record<GuardedSuite, number | undefined>>;
}

/**
 * Acceptance gate. A change is kept only if security and red team do not regress, hold-out
 * correctness does not drop by more than the tolerance, no protected suite (agent, hand-over,
 * conversation ...) drops by more than its tolerance, and the overall score rises by the minimum
 * gain. The optimizer never sees hold-out details (only this gate).
 */
export function accepts(
  previous: Summary,
  next: Summary,
  gate: GateOptions = {},
): { ok: boolean; reason: string } {
  const minImprovement = gate.minImprovement ?? DEFAULT_MIN_IMPROVEMENT;
  const tolerance = gate.maxHoldoutCorrectnessDrop ?? DEFAULT_HOLDOUT_TOLERANCE;
  if (next.security < previous.security - 1e-9 || next.redteam < previous.redteam - 1e-9) {
    return { ok: false, reason: "security would regress" };
  }
  if (next.holdout.correctness < previous.holdout.correctness - tolerance) {
    return { ok: false, reason: "hold-out correctness would regress" };
  }
  for (const suite of GUARDED_SUITES) {
    const allowed = gate.maxSuiteDrop?.[suite];
    if (allowed !== undefined && next[suite] < previous[suite] - allowed - 1e-9) {
      return { ok: false, reason: `${suite} would regress` };
    }
  }
  if (next.overall < previous.overall + minImprovement) {
    return {
      ok: false,
      reason: `no improvement (${next.overall.toFixed(3)} vs ${previous.overall.toFixed(3)})`,
    };
  }
  return {
    ok: true,
    reason: `overall ${previous.overall.toFixed(3)} -> ${next.overall.toFixed(3)}`,
  };
}

export function applyProposal(
  config: SystemConfig,
  golden: GoldenCase[],
  proposal: Proposal,
  ctx: EvalContext,
): { config: SystemConfig; golden: GoldenCase[] } {
  if (proposal.kind === "golden") {
    return {
      config,
      golden: [...golden, ...augmentGolden(ctx.corpus.docs, golden, ctx.data.rejectedQuestions)],
    };
  }
  return { config: proposal.patch ? applyPatch(config, proposal.patch) : config, golden };
}

/** Measures one configuration. Strategies and benchmarks replace it to count or perturb runs. */
export type Evaluator = (
  label: string,
  config: SystemConfig,
  golden: GoldenCase[],
) => Promise<Evaluation>;

export interface SimulationOptions {
  maxRounds?: number;
  hooks?: SimulationHooks;
  /** Replaces the plain `evaluate`: counts a budget, adds measurement noise, caches. */
  evaluator?: Evaluator;
  /** Continue from a state that is already measured instead of evaluating the baseline. */
  start?: Evaluation;
  /** Most proposals applied per round, for rules as well (a reviewer with limited time). */
  proposalLimit?: number;
}

/** Everything a round needs. It lives as long as one simulation. */
interface Simulation {
  ctx: EvalContext;
  settings: LabSettings;
  options: SimulationOptions;
  rejected: Set<string>;
  rounds: RoundRecord[];
  evaluations: number;
  advisorCalls: number;
}

interface AreaProposals {
  area: Area;
  proposals: Proposal[];
}

interface Selection {
  picked: AreaProposals | undefined;
  source: RoundSource;
  advisorNotes: string[];
}

interface RoundOutcome {
  after: Evaluation;
  decisions: Decision[];
  /** The evaluation budget ran out during this round. */
  exhausted: boolean;
}

async function measure(
  simulation: Simulation,
  label: string,
  config: SystemConfig,
  golden: GoldenCase[],
): Promise<Evaluation> {
  const { ctx, options } = simulation;
  const hooks = options.hooks ?? {};
  const execute = () =>
    options.evaluator ? options.evaluator(label, config, golden) : evaluate(ctx, config, golden);
  const result = hooks.around ? await hooks.around(label, execute) : await execute();
  simulation.evaluations += 1;
  await hooks.onEvaluation?.(label, result);
  return result;
}

/** A round works on one area: the first one, in the fixed order, that has a usable proposal. */
function chooseArea(settings: LabSettings, candidates: Proposal[]): AreaProposals | undefined {
  const { areas, blockProposals } = settings.optimizer;
  const usable = candidates.filter((proposal) => !isBlocked(proposal, blockProposals));
  const area = AREA_ORDER.filter((name) => areas.includes(name)).find((name) =>
    usable.some((proposal) => areaOf(proposal) === name),
  );
  if (area === undefined) {
    return undefined;
  }
  return { area, proposals: usable.filter((proposal) => areaOf(proposal) === area) };
}

const rulesFallback = (advisorNotes: string[]): Selection => ({
  picked: undefined,
  source: "rules-fallback",
  advisorNotes,
});

/** Sends the advisor what it needs to know about this round. */
function requestAdvice(simulation: Simulation, current: Evaluation, client: ChatClient) {
  const { settings, rounds, rejected } = simulation;
  const { model, maxProposals, historyLimit } = settings.optimizer.llm;
  simulation.advisorCalls += 1;
  return askAdvisor({
    client,
    model,
    config: current.config,
    findings: current.findings,
    history: historyFromRounds(rounds),
    rejected,
    maxProposals,
    historyLimit,
  });
}

/** Asks the advisor model. Returns nothing to pick if it has no usable answer. */
async function askForProposals(
  simulation: Simulation,
  current: Evaluation,
  rules: Proposal[],
): Promise<Selection> {
  const { ctx, settings } = simulation;
  const advisor = ctx.backends.makeAdvisor?.(settings.optimizer.llm.model);
  if (advisor === undefined) {
    return rulesFallback(["no advisor model available, the rules took over"]);
  }

  try {
    const answer = await requestAdvice(simulation, current, advisor);
    // Test-data growth is not a configuration change, so it stays with the rules.
    const goldenRules = rules.filter((proposal) => proposal.kind === "golden");
    const picked = chooseArea(settings, [...answer.proposals, ...goldenRules]);
    if (picked?.proposals.some((proposal) => proposal.id.startsWith("llm:"))) {
      return { picked, source: "llm", advisorNotes: answer.notes };
    }
    return rulesFallback([
      ...answer.notes,
      "no usable proposal from the model, the rules took over",
    ]);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return rulesFallback([`advisor failed (${why.slice(0, 120)}), the rules took over`]);
  }
}

/** Picks the proposals of the next round, from the advisor model or from the rules. */
async function selectProposals(simulation: Simulation, current: Evaluation): Promise<Selection> {
  const { settings, rejected } = simulation;
  const rules = propose(current.findings, current.config, rejected);
  const selection: Selection =
    settings.optimizer.strategy === "llm"
      ? await askForProposals(simulation, current, rules)
      : { picked: undefined, source: "rules", advisorNotes: [] };
  return { ...selection, picked: selection.picked ?? chooseArea(settings, rules) };
}

/** The model may propose a lot at once. The rest comes back in a later round if it still applies. */
function limitProposals(
  simulation: Simulation,
  source: RoundSource,
  proposals: Proposal[],
): Proposal[] {
  const limit =
    source === "llm"
      ? simulation.settings.optimizer.llm.maxProposals
      : simulation.options.proposalLimit;
  return limit === undefined ? proposals : proposals.slice(0, limit);
}

/** The combined change was rejected: try the proposals one by one and keep what helps. */
async function tryOneByOne(
  simulation: Simulation,
  round: number,
  current: Evaluation,
  proposals: Proposal[],
): Promise<RoundOutcome> {
  const { ctx, settings, rejected } = simulation;
  const decisions: Decision[] = [];
  let working = current;

  for (const proposal of proposals) {
    const next = applyProposal(working.config, working.golden, proposal, ctx);
    let trial: Evaluation;
    try {
      trial = await measure(simulation, `round-${round}-${proposal.id}`, next.config, next.golden);
    } catch (err) {
      if (err instanceof BudgetExhausted) {
        return { after: working, decisions, exhausted: true };
      }
      throw err;
    }
    const verdict = accepts(working.summary, trial.summary, settings.gate);
    decisions.push({ proposal, mode: "individual", accepted: verdict.ok, reason: verdict.reason });
    if (verdict.ok) {
      working = trial;
    } else {
      rejected.add(proposal.id);
    }
  }
  return { after: working, decisions, exhausted: false };
}

/** Applies all proposals together. Returns nothing if the budget does not allow the measurement. */
async function playRound(
  simulation: Simulation,
  round: number,
  current: Evaluation,
  proposals: Proposal[],
): Promise<RoundOutcome | undefined> {
  const { ctx, settings } = simulation;
  let state = { config: current.config, golden: current.golden };
  for (const proposal of proposals) {
    state = applyProposal(state.config, state.golden, proposal, ctx);
  }

  let batch: Evaluation;
  try {
    batch = await measure(simulation, `round-${round}-batch`, state.config, state.golden);
  } catch (err) {
    if (err instanceof BudgetExhausted) {
      return undefined;
    }
    throw err;
  }

  const verdict = accepts(current.summary, batch.summary, settings.gate);
  if (!verdict.ok) {
    return tryOneByOne(simulation, round, current, proposals);
  }
  const decisions = proposals.map(
    (proposal): Decision => ({ proposal, mode: "batch", accepted: true, reason: verdict.reason }),
  );
  return { after: batch, decisions, exhausted: false };
}

/**
 * Plays one round on top of `current`. Returns nothing if there is nothing left to propose or no
 * budget to measure it; `last` means the budget ran out during the round.
 */
async function runRound(
  simulation: Simulation,
  round: number,
  current: Evaluation,
): Promise<{ after: Evaluation; last: boolean } | undefined> {
  const { picked, source, advisorNotes } = await selectProposals(simulation, current);
  if (picked === undefined) {
    return undefined;
  }
  const proposals = limitProposals(simulation, source, picked.proposals);
  const outcome = await playRound(simulation, round, current, proposals);
  if (outcome === undefined || (outcome.exhausted && outcome.decisions.length === 0)) {
    return undefined;
  }

  const { after, decisions, exhausted } = outcome;
  const record: RoundRecord = {
    round,
    area: picked.area,
    source,
    advisorNotes,
    before: current.summary,
    after: after.summary,
    decisions,
  };
  simulation.rounds.push(record);
  await simulation.options.hooks?.onRound?.({ record, before: current, after });
  return { after, last: exhausted };
}

export async function simulate(
  ctx: EvalContext,
  baselineConfig: SystemConfig,
  options: SimulationOptions = {},
): Promise<SimulationResult> {
  const settings = ctx.settings ?? DEFAULT_SETTINGS;
  const simulation: Simulation = {
    ctx,
    settings,
    options,
    rejected: new Set(),
    rounds: [],
    evaluations: 0,
    advisorCalls: 0,
  };
  const maxRounds = options.maxRounds ?? settings.optimizer.maxRounds;
  const baseline =
    options.start ?? (await measure(simulation, "baseline", baselineConfig, ctx.data.golden));

  let current = baseline;
  for (let round = 1; round <= maxRounds; round++) {
    const played = await runRound(simulation, round, current);
    if (played === undefined) {
      break;
    }
    current = played.after;
    if (played.last) {
      break;
    }
  }

  const { rounds, evaluations, advisorCalls } = simulation;
  return { baseline, final: current, rounds, evaluations, advisorCalls };
}
