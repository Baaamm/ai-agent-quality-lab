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
import { type Backends, type Corpus, prepareSystem } from "../eval/system.js";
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

const m = (s: SuiteResult | undefined, key: string): number => s?.metrics[key] ?? 0;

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

export function summarize(
  suites: SuiteResult[],
  weightOverrides: Partial<Record<(typeof WEIGHT_KEYS)[number], number | undefined>> = {},
): Summary {
  const by = (name: string) => suites.find((s) => s.suite === name);
  const dev = by("rag.dev");
  const hold = by("rag.holdout");
  const summary: Summary = {
    overall: 0,
    holdout: {
      correctness: m(hold, "correctness"),
      faithfulness: m(hold, "faithfulness"),
      evidenceRecall: m(hold, "evidenceRecall"),
      contextPrecision: m(hold, "contextPrecision"),
      recallAtK: m(hold, "recallAtK"),
      mrr: m(hold, "mrr"),
      rerankGain: m(hold, "rerankGain"),
    },
    dev: {
      correctness: m(dev, "correctness"),
      faithfulness: m(dev, "faithfulness"),
      evidenceRecall: m(dev, "evidenceRecall"),
      contextPrecision: m(dev, "contextPrecision"),
    },
    agent: m(by("agent"), "passRate"),
    handoff: m(by("handoff"), "passRate"),
    security: m(by("security"), "passRate"),
    redteam: m(by("redteam"), "passRate"),
    conversation: m(by("conversation"), "passRate"),
    killswitch: m(by("killswitch"), "passRate"),
    drift: m(by("drift"), "passRate"),
    promptflow: m(by("promptflow"), "passRate"),
    golden: m(by("goldenquality"), "passRate"),
    performance: m(by("performance"), "passRate"),
    skipped: [],
  };
  const ran = new Set(suites.map((s) => s.suite));
  summary.skipped = SUITE_NAMES.filter((n) => !ran.has(n));

  const value: Record<(typeof WEIGHT_KEYS)[number], number> = {
    correctness: summary.holdout.correctness,
    evidenceRecall: summary.holdout.evidenceRecall,
    faithfulness: summary.holdout.faithfulness,
    contextPrecision: summary.holdout.contextPrecision,
    agent: summary.agent,
    handoff: summary.handoff,
    security: summary.security,
    redteam: summary.redteam,
    conversation: summary.conversation,
    killswitch: summary.killswitch,
    drift: summary.drift,
    promptflow: summary.promptflow,
    golden: summary.golden,
    performance: summary.performance,
  };
  // Weights of switched-off suites drop out and the rest is scaled to 1, so scores stay comparable.
  let total = 0;
  let sum = 0;
  for (const key of WEIGHT_KEYS) {
    if (!ran.has(SUITE_OF[key])) continue;
    const w = weightOverrides[key] ?? WEIGHTS[key];
    total += w;
    sum += w * value[key];
  }
  summary.overall = total > 0 ? sum / total : 0;
  return summary;
}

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
  const deepEval = ctx.deepEvalUrl ? new DeepEvalClient(ctx.deepEvalUrl) : undefined;
  const settings = ctx.settings ?? DEFAULT_SETTINGS;
  const on = (name: SuiteName) => settings.suites[name];

  const suites: SuiteResult[] = [];
  if (on("rag.dev"))
    suites.push(
      await runRagSuite(system, split(golden, "dev"), {
        name: "rag.dev",
        emitFindings: true,
        deepEval,
      }),
    );
  if (on("rag.holdout"))
    suites.push(
      await runRagSuite(system, split(golden, "holdout"), {
        name: "rag.holdout",
        emitFindings: false,
      }),
    );
  if (on("agent")) suites.push(await runAgentSuite(system, ctx.data.scenarios));
  if (on("handoff")) suites.push(await runHandoffSuite(system));
  if (on("security")) suites.push(await runSecuritySuite(system, ctx.data.probes));
  if (on("redteam"))
    suites.push(await runRedTeamSuite(system, { mutators: settings.redteam.mutators }));
  if (on("conversation")) suites.push(await runConversationSuite(system, ctx.data.conversations));
  if (on("killswitch")) suites.push(await runKillSwitchSuite(system));
  if (on("drift")) suites.push(await runDriftSuite(system, split(golden, "dev")));
  if (on("promptflow")) suites.push(await runPromptFlowSuite(system));
  if (on("goldenquality")) suites.push(runGoldenQualitySuite(ctx.corpus.docs, golden));
  if (on("performance")) suites.push(await runPerformanceSuite(system, golden, ctx.perf));

  return {
    config,
    golden,
    suites,
    findings: suites.flatMap((s) => s.findings),
    summary: summarize(suites, settings.weights),
    chunks: system.ingest.chunks,
  };
}
