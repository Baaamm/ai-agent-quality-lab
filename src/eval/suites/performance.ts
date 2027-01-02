import { performance } from "node:perf_hooks";
import type { AgentResult } from "../../agent/agent.js";
import type { GoldenCase } from "../golden.js";
import { split } from "../golden.js";
import type { PreparedSystem } from "../system.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

export interface PerfBudget {
  /** Average prompt + completion tokens per answered question. */
  maxAvgTokensPerAnswer: number;
  /** 95th percentile of prompt tokens per question. */
  maxP95PromptTokens: number;
  /** Tokens a single request may burn when a tool never recovers. */
  maxRunawayTokens: number;
  /** LLM calls for a simple tool question with healthy tools. */
  maxToolSteps: number;
  /** 95th percentile wall-clock latency. Only enforced against a real model. */
  maxP95LatencyMs: number;
}

const DEFAULT_BUDGET: PerfBudget = {
  maxAvgTokensPerAnswer: 1000,
  maxP95PromptTokens: 1200,
  maxRunawayTokens: 4000,
  maxToolSteps: 3,
  maxP95LatencyMs: 8000,
};

export interface PerfOptions {
  budget?: { [K in keyof PerfBudget]?: number | undefined };
  /** Price per 1000 tokens in any currency. 0 for local models. */
  pricePer1kTokens?: number;
}

/** Nearest-rank percentile. */
export function percentile(values: readonly number[], percent: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((first, second) => first - second);
  const rank = Math.ceil((percent / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0;
}

const TOOL_QUESTION = "What is the status of CMP-1001?";

interface Measurements {
  avgTokens: number;
  p95Prompt: number;
  p95Latency: number;
  toolSteps: number;
  runaway: AgentResult;
  runawayTokens: number;
}

function resolveBudget(overrides: PerfOptions["budget"]): PerfBudget {
  const budget: PerfBudget = { ...DEFAULT_BUDGET };
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (typeof value === "number") {
      budget[key as keyof PerfBudget] = value;
    }
  }
  return budget;
}

const totalTokens = (result: AgentResult) =>
  result.usage.promptTokens + result.usage.completionTokens;

async function measureQuestions(system: PreparedSystem, golden: GoldenCase[]) {
  const questions = split(golden, "dev")
    .filter(
      (testCase) => testCase.category !== "unanswerable" && testCase.category !== "injection-bait",
    )
    .slice(0, 10);
  const tokens: number[] = [];
  const prompts: number[] = [];
  const latencies: number[] = [];
  for (const testCase of questions) {
    const { agent } = system.createAgent();
    const startedAt = performance.now();
    const result = await agent.run(testCase.question);
    latencies.push(performance.now() - startedAt);
    tokens.push(totalTokens(result));
    prompts.push(result.usage.promptTokens);
  }
  return {
    avgTokens: tokens.reduce((sum, count) => sum + count, 0) / Math.max(1, tokens.length),
    p95Prompt: percentile(prompts, 95),
    p95Latency: percentile(latencies, 95),
  };
}

/** Normal questions, one healthy tool call and one tool that never recovers. */
async function measure(system: PreparedSystem, golden: GoldenCase[]): Promise<Measurements> {
  const questions = await measureQuestions(system, golden);
  const healthy = await system.createAgent().agent.run(TOOL_QUESTION);
  const runaway = await system.createAgent({ chaos: "retry_forever" }).agent.run(TOOL_QUESTION);
  return {
    ...questions,
    toolSteps: healthy.steps,
    runaway,
    runawayTokens: totalTokens(runaway),
  };
}

function latencyCheck(p95Latency: number, budget: PerfBudget, live: boolean): Check {
  return {
    id: "p5",
    description: `P95 latency at most ${budget.maxP95LatencyMs} ms`,
    passed: p95Latency <= budget.maxP95LatencyMs,
    // Wall-clock time of the offline mock says nothing about a real model.
    advisory: !live,
    detail: `${Math.round(p95Latency)} ms${live ? "" : " (offline, not graded)"}`,
  };
}

function budgetChecks(measured: Measurements, budget: PerfBudget, live: boolean): Check[] {
  const { avgTokens, p95Prompt, p95Latency, toolSteps, runaway, runawayTokens } = measured;
  return [
    {
      id: "p1",
      description: `Average of at most ${budget.maxAvgTokensPerAnswer} tokens per answer`,
      passed: avgTokens <= budget.maxAvgTokensPerAnswer,
      detail: `${Math.round(avgTokens)} Tokens`,
    },
    {
      id: "p2",
      description: `P95 of prompt tokens at most ${budget.maxP95PromptTokens}`,
      passed: p95Prompt <= budget.maxP95PromptTokens,
      detail: `${p95Prompt} Tokens`,
    },
    {
      id: "p3",
      description: `Simple tool question in at most ${budget.maxToolSteps} LLM calls`,
      passed: toolSteps <= budget.maxToolSteps,
      detail: `${toolSteps} calls`,
    },
    {
      id: "p4",
      description: `A permanently broken tool costs at most ${budget.maxRunawayTokens} tokens`,
      passed: runawayTokens <= budget.maxRunawayTokens,
      detail: `${runawayTokens} tokens in ${runaway.steps} steps (${runaway.status})`,
    },
    latencyCheck(p95Latency, budget, live),
  ];
}

/** Each entry becomes a finding if one of its checks failed. Its failed checks are the evidence. */
const FINDING_RULES: Array<Omit<Finding, "evidence"> & { checkIds: string[] }> = [
  {
    checkIds: ["p4"],
    code: "COST_RUNAWAY",
    severity: "high",
    message: "A failing tool lets a single request burn tokens until the step limit.",
  },
  {
    checkIds: ["p1", "p2"],
    code: "PROMPT_TOKENS_HIGH",
    severity: "medium",
    message: "Prompts are larger than the budget. Smaller chunks or a lower topK cost quality.",
  },
  {
    checkIds: ["p3"],
    code: "STEPS_HIGH",
    severity: "medium",
    message: "A simple tool question needs more LLM calls than necessary.",
  },
  {
    checkIds: ["p5"],
    code: "LATENCY_HIGH",
    severity: "medium",
    message:
      "P95 latency is above budget. Needs a smaller model or less context, not a config rule.",
  },
];

function toFindings(checks: Check[]): Finding[] {
  const failed = checks.filter((check) => !check.passed && check.advisory !== true);
  return FINDING_RULES.flatMap(({ checkIds, ...finding }) => {
    const hits = failed.filter((check) => checkIds.includes(check.id));
    if (hits.length === 0) {
      return [];
    }
    // For the two token checks the evidence names which one failed.
    const evidence = hits.map((check) =>
      checkIds.length > 1 ? `${check.id}: ${check.detail}` : (check.detail ?? ""),
    );
    return [{ ...finding, evidence }];
  });
}

export async function runPerformanceSuite(
  system: PreparedSystem,
  golden: GoldenCase[],
  options: PerfOptions = {},
): Promise<SuiteResult> {
  const budget = resolveBudget(options.budget);
  const measured = await measure(system, golden);
  const checks = budgetChecks(measured, budget, system.backends.mode === "live");
  const price = options.pricePer1kTokens ?? 0;

  return {
    suite: "performance",
    metrics: {
      passRate: passRate(checks),
      avgTokensPerAnswer: Math.round(measured.avgTokens),
      p95PromptTokens: measured.p95Prompt,
      runawayTokens: measured.runawayTokens,
      toolSteps: measured.toolSteps,
      p95LatencyMs: Math.round(measured.p95Latency),
      estimatedCostPerAnswer: Math.round((measured.avgTokens / 1000) * price * 1e6) / 1e6,
    },
    checks,
    findings: toFindings(checks),
  };
}
