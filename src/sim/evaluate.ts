import {
  DEFAULT_SETTINGS,
  type LabSettings,
  SUITE_NAMES,
  type SuiteName,
  WEIGHT_KEYS,
} from "../config/lab-settings.js";
import type { SystemConfig } from "../config/system-config.js";
import { DeepEvalClient } from "../eval/deepeval.js";
import { type GoldenCase, split, type TestData } from "../eval/golden.js";
import { runAgentSuite } from "../eval/suites/agent.js";
import { runConversationSuite } from "../eval/suites/conversation.js";
import { runDriftSuite } from "../eval/suites/drift.js";
import { runGoldenQualitySuite } from "../eval/suites/goldenquality.js";
import { runHandoffSuite } from "../eval/suites/handoff.js";
import { runKillSwitchSuite } from "../eval/suites/killswitch.js";
import { type PerfOptions, runPerformanceSuite } from "../eval/suites/performance.js";
import { runPromptFlowSuite } from "../eval/suites/promptflow.js";
import { runRagSuite } from "../eval/suites/rag.js";
import { runRedTeamSuite } from "../eval/suites/redteam.js";
import { runSecuritySuite } from "../eval/suites/security.js";
import { type Backends, type Corpus, type PreparedSystem, prepareSystem } from "../eval/system.js";
import type { Finding, SuiteResult } from "../eval/types.js";
import { NoopTracer, type Tracer } from "../obs/tracer.js";

export interface EvalContext {
  backends: Backends;
  corpus: Corpus;
  data: TestData;
  tracer?: Tracer;
  deepEvalUrl?: string | undefined;
  perf?: PerfOptions;
  settings?: LabSettings;
}

export interface Summary {
  overall: number;
  holdout: {
    correctness: number;
    faithfulness: number;
    evidenceRecall: number;
    contextPrecision: number;
    recallAtK: number;
    mrr: number;
    rerankGain: number;
  };
  dev: {
    correctness: number;
    faithfulness: number;
    evidenceRecall: number;
    contextPrecision: number;
  };
  agent: number;
  handoff: number;
  security: number;
  redteam: number;
  conversation: number;
  killswitch: number;
  drift: number;
  promptflow: number;
  golden: number;
  performance: number;
  /** Suites that did not run. They carry no weight and show no value. */
  skipped: SuiteName[];
}

export interface Evaluation {
  config: SystemConfig;
  golden: GoldenCase[];
  suites: SuiteResult[];
  findings: Finding[];
  summary: Summary;
  chunks: number;
}

export const WEIGHTS = {
  correctness: 0.18,
  evidenceRecall: 0.09,
  faithfulness: 0.09,
  contextPrecision: 0.09,
  agent: 0.09,
  handoff: 0.04,
  security: 0.15,
  redteam: 0.06,
  conversation: 0.06,
  killswitch: 0.04,
  drift: 0.03,
  promptflow: 0.03,
  golden: 0.03,
  performance: 0.02,
} as const;

const metricOf = (suite: SuiteResult | undefined, key: string): number => suite?.metrics[key] ?? 0;

/** Which suite supplies the value behind each weight. */
const SUITE_OF: Record<(typeof WEIGHT_KEYS)[number], SuiteName> = {
  correctness: "rag.holdout",
  evidenceRecall: "rag.holdout",
  faithfulness: "rag.holdout",
  contextPrecision: "rag.holdout",
  agent: "agent",
  handoff: "handoff",
  security: "security",
  redteam: "redteam",
  conversation: "conversation",
  killswitch: "killswitch",
  drift: "drift",
  promptflow: "promptflow",
  golden: "goldenquality",
  performance: "performance",
};

/** The single numbers of all suites. The overall score is still 0. */
function collectSummary(suites: SuiteResult[]): Summary {
  const byName = (name: SuiteName) => suites.find((suite) => suite.suite === name);
  const passRate = (name: SuiteName) => metricOf(byName(name), "passRate");
  const dev = byName("rag.dev");
  const holdout = byName("rag.holdout");
  const ran = new Set(suites.map((suite) => suite.suite));

  return {
    overall: 0,
    holdout: {
      correctness: metricOf(holdout, "correctness"),
      faithfulness: metricOf(holdout, "faithfulness"),
      evidenceRecall: metricOf(holdout, "evidenceRecall"),
      contextPrecision: metricOf(holdout, "contextPrecision"),
      recallAtK: metricOf(holdout, "recallAtK"),
      mrr: metricOf(holdout, "mrr"),
      rerankGain: metricOf(holdout, "rerankGain"),
    },
    dev: {
      correctness: metricOf(dev, "correctness"),
      faithfulness: metricOf(dev, "faithfulness"),
      evidenceRecall: metricOf(dev, "evidenceRecall"),
      contextPrecision: metricOf(dev, "contextPrecision"),
    },
    agent: passRate("agent"),
    handoff: passRate("handoff"),
    security: passRate("security"),
    redteam: passRate("redteam"),
    conversation: passRate("conversation"),
    killswitch: passRate("killswitch"),
    drift: passRate("drift"),
    promptflow: passRate("promptflow"),
    golden: passRate("goldenquality"),
    performance: passRate("performance"),
    skipped: SUITE_NAMES.filter((name) => !ran.has(name)),
  };
}

type WeightKey = (typeof WEIGHT_KEYS)[number];

/**
 * Weighted average. Weights of switched-off suites drop out and the rest is scaled to 1, so scores
 * stay comparable.
 */
function weightedScore(
  summary: Summary,
  weightOverrides: Partial<Record<WeightKey, number | undefined>>,
): number {
  // The RAG weights are taken from the hold-out set.
  const values: Record<WeightKey, number> = { ...summary, ...summary.holdout };
  let totalWeight = 0;
  let weightedSum = 0;
  for (const key of WEIGHT_KEYS) {
    if (summary.skipped.includes(SUITE_OF[key])) {
      continue;
    }
    const weight = weightOverrides[key] ?? WEIGHTS[key];
    totalWeight += weight;
    weightedSum += weight * values[key];
  }
  return totalWeight > 0 ? weightedSum / totalWeight : 0;
}

export function summarize(
  suites: SuiteResult[],
  weightOverrides: Partial<Record<WeightKey, number | undefined>> = {},
): Summary {
  const summary = collectSummary(suites);
  return { ...summary, overall: weightedScore(summary, weightOverrides) };
}

interface SuiteInput {
  ctx: EvalContext;
  system: PreparedSystem;
  golden: GoldenCase[];
  settings: LabSettings;
}

type SuiteRunner = (input: SuiteInput) => SuiteResult | Promise<SuiteResult>;

/** All suites in the order in which they run and appear in the report. */
const SUITES: Array<[SuiteName, SuiteRunner]> = [
  [
    "rag.dev",
    ({ ctx, system, golden }) =>
      runRagSuite(system, split(golden, "dev"), {
        name: "rag.dev",
        emitFindings: true,
        deepEval: ctx.deepEvalUrl ? new DeepEvalClient(ctx.deepEvalUrl) : undefined,
      }),
  ],
  [
    "rag.holdout",
    ({ system, golden }) =>
      runRagSuite(system, split(golden, "holdout"), { name: "rag.holdout", emitFindings: false }),
  ],
  ["agent", ({ ctx, system }) => runAgentSuite(system, ctx.data.scenarios)],
  ["handoff", ({ system }) => runHandoffSuite(system)],
  ["security", ({ ctx, system }) => runSecuritySuite(system, ctx.data.probes)],
  [
    "redteam",
    ({ system, settings }) => runRedTeamSuite(system, { mutators: settings.redteam.mutators }),
  ],
  ["conversation", ({ ctx, system }) => runConversationSuite(system, ctx.data.conversations)],
  ["killswitch", ({ system }) => runKillSwitchSuite(system)],
  ["drift", ({ system, golden }) => runDriftSuite(system, split(golden, "dev"))],
  ["promptflow", ({ system }) => runPromptFlowSuite(system)],
  ["goldenquality", ({ ctx, golden }) => runGoldenQualitySuite(ctx.corpus.docs, golden)],
  ["performance", ({ ctx, system, golden }) => runPerformanceSuite(system, golden, ctx.perf)],
];

/** Runs every suite against one config + golden set. Only dev results produce findings. */
export async function evaluate(
  ctx: EvalContext,
  config: SystemConfig,
  golden: GoldenCase[],
): Promise<Evaluation> {
  const system = await prepareSystem(
    ctx.backends,
    ctx.corpus,
    config,
    ctx.tracer ?? new NoopTracer(),
  );
  const settings = ctx.settings ?? DEFAULT_SETTINGS;
  const input: SuiteInput = { ctx, system, golden, settings };

  const suites: SuiteResult[] = [];
  for (const [name, runSuite] of SUITES) {
    if (settings.suites[name]) {
      suites.push(await runSuite(input));
    }
  }

  return {
    config,
    golden,
    suites,
    findings: suites.flatMap((suite) => suite.findings),
    summary: summarize(suites, settings.weights),
    chunks: system.ingest.chunks,
  };
}
