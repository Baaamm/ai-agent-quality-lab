import { DEFAULT_SETTINGS, type LabSettings } from "../config/lab-settings.js";
import { applyPatch, type SystemConfig } from "../config/system-config.js";
import type { GoldenCase } from "../eval/golden.js";
import { augmentGolden } from "../eval/suites/goldenquality.js";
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
const EPS = 5e-3;
const HOLDOUT_TOLERANCE = 0.02;

/** Suite scores in the summary that the gate can protect with a largest tolerated drop. */
export const GUARDED_SUITES = [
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
  const eps = gate.minImprovement ?? EPS;
  const tolerance = gate.maxHoldoutCorrectnessDrop ?? HOLDOUT_TOLERANCE;
  if (next.security < previous.security - 1e-9 || next.redteam < previous.redteam - 1e-9)
    return { ok: false, reason: "security would regress" };
  if (next.holdout.correctness < previous.holdout.correctness - tolerance)
    return { ok: false, reason: "hold-out correctness would regress" };
  for (const suite of GUARDED_SUITES) {
    const allowed = gate.maxSuiteDrop?.[suite];
    if (allowed !== undefined && next[suite] < previous[suite] - allowed - 1e-9)
      return { ok: false, reason: `${suite} would regress` };
  }
  if (next.overall < previous.overall + eps)
    return {
      ok: false,
      reason: `no improvement (${next.overall.toFixed(3)} vs ${previous.overall.toFixed(3)})`,
    };
  return {
    ok: true,
    reason: `overall ${previous.overall.toFixed(3)} -> ${next.overall.toFixed(3)}`,
  };
}

export function applyProposal(
  config: SystemConfig,
  golden: GoldenCase[],
  p: Proposal,
  ctx: EvalContext,
): { config: SystemConfig; golden: GoldenCase[] } {
  if (p.kind === "golden")
    return {
      config,
      golden: [...golden, ...augmentGolden(ctx.corpus.docs, golden, ctx.data.rejectedQuestions)],
    };
  return { config: p.patch ? applyPatch(config, p.patch) : config, golden };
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

export async function simulate(
  ctx: EvalContext,
  baselineConfig: SystemConfig,
  options: SimulationOptions = {},
): Promise<SimulationResult> {
  const settings: LabSettings = ctx.settings ?? DEFAULT_SETTINGS;
  const maxRounds = options.maxRounds ?? settings.optimizer.maxRounds;
  const gate: GateOptions = settings.gate;
  const areas = AREA_ORDER.filter((a) => settings.optimizer.areas.includes(a));
  const { strategy, llm: advisorSettings, blockProposals } = settings.optimizer;
  const choose = (list: Proposal[]): { area: Area; proposals: Proposal[] } | undefined => {
    const usable = list.filter((p) => !isBlocked(p, blockProposals));
    const area = areas.find((a) => usable.some((p) => areaOf(p) === a));
    return area === undefined
      ? undefined
      : { area, proposals: usable.filter((p) => areaOf(p) === area) };
  };
  const hooks = options.hooks ?? {};
  let evaluations = 0;
  let advisorCalls = 0;

  const run = async (
    label: string,
    config: SystemConfig,
    golden: GoldenCase[],
  ): Promise<Evaluation> => {
    const exec = () =>
      options.evaluator ? options.evaluator(label, config, golden) : evaluate(ctx, config, golden);
    const result = hooks.around ? await hooks.around(label, exec) : await exec();
    evaluations += 1;
    await hooks.onEvaluation?.(label, result);
    return result;
  };

  const baseline = options.start ?? (await run("baseline", baselineConfig, ctx.data.golden));
  let current = baseline;
  const rejected = new Set<string>();
  const rounds: RoundRecord[] = [];

  for (let round = 1; round <= maxRounds; round++) {
    const rules = propose(current.findings, current.config, rejected);
    let source: RoundSource = "rules";
    let advisorNotes: string[] = [];
    let picked: ReturnType<typeof choose>;

    if (strategy === "llm") {
      const advisor = ctx.backends.makeAdvisor?.(advisorSettings.model);
      if (advisor === undefined) {
        advisorNotes = ["no advisor model available, the rules took over"];
      } else {
        try {
          advisorCalls += 1;
          const answer = await askAdvisor({
            client: advisor,
            model: advisorSettings.model,
            config: current.config,
            findings: current.findings,
            history: historyFromRounds(rounds),
            rejected,
            maxProposals: advisorSettings.maxProposals,
            historyLimit: advisorSettings.historyLimit,
          });
          advisorNotes = answer.notes;
          // Test-data growth is not a configuration change, so it stays with the rules.
          const candidate = choose([
            ...answer.proposals,
            ...rules.filter((p) => p.kind === "golden"),
          ]);
          if (candidate?.proposals.some((p) => p.id.startsWith("llm:"))) {
            picked = candidate;
            source = "llm";
          } else {
            advisorNotes.push("no usable proposal from the model, the rules took over");
          }
        } catch (err) {
          const why = err instanceof Error ? err.message : String(err);
          advisorNotes = [`advisor failed (${why.slice(0, 120)}), the rules took over`];
        }
      }
      if (picked === undefined) source = "rules-fallback";
    }
    picked ??= choose(rules);
    if (picked === undefined) break;
    const { area } = picked;
    // The model may propose for several areas at once. A round works on one area and takes at most
    // maxProposals of it; the rest come back in a later round if they still apply.
    const proposals =
      source === "llm"
        ? picked.proposals.slice(0, advisorSettings.maxProposals)
        : options.proposalLimit !== undefined
          ? picked.proposals.slice(0, options.proposalLimit)
          : picked.proposals;

    const decisions: Decision[] = [];
    let state = { config: current.config, golden: current.golden };
    for (const p of proposals) state = applyProposal(state.config, state.golden, p, ctx);
    let candidate: Evaluation;
    try {
      candidate = await run(`round-${round}-batch`, state.config, state.golden);
    } catch (err) {
      if (err instanceof BudgetExhausted) break;
      throw err;
    }
    const verdict = accepts(current.summary, candidate.summary, gate);

    if (verdict.ok) {
      for (const proposal of proposals)
        decisions.push({ proposal, mode: "batch", accepted: true, reason: verdict.reason });
      const record: RoundRecord = {
        round,
        area,
        source,
        advisorNotes,
        before: current.summary,
        after: candidate.summary,
        decisions,
      };
      rounds.push(record);
      const previous = current;
      current = candidate;
      await hooks.onRound?.({ record, before: previous, after: current });
      continue;
    }

    // The combined change was rejected. Try the proposals one by one and keep what helps.
    let working = current;
    let exhausted = false;
    for (const p of proposals) {
      const next = applyProposal(working.config, working.golden, p, ctx);
      let trial: Evaluation;
      try {
        trial = await run(`round-${round}-${p.id}`, next.config, next.golden);
      } catch (err) {
        if (err instanceof BudgetExhausted) {
          exhausted = true;
          break;
        }
        throw err;
      }
      const v = accepts(working.summary, trial.summary, gate);
      decisions.push({ proposal: p, mode: "individual", accepted: v.ok, reason: v.reason });
      if (v.ok) working = trial;
      else rejected.add(p.id);
    }
    if (exhausted && decisions.length === 0) break;
    const record: RoundRecord = {
      round,
      area,
      source,
      advisorNotes,
      before: current.summary,
      after: working.summary,
      decisions,
    };
    rounds.push(record);
    const previous = current;
    current = working;
    await hooks.onRound?.({ record, before: previous, after: current });
    if (exhausted) break;
  }

  return { baseline, final: current, rounds, evaluations, advisorCalls };
}
