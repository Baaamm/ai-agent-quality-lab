import { performance } from "node:perf_hooks";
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

export const DEFAULT_BUDGET: PerfBudget = {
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
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0;
}

const TOOL_QUESTION = "What is the status of CMP-1001?";

export async function runPerformanceSuite(
  system: PreparedSystem,
  golden: GoldenCase[],
  options: PerfOptions = {},
): Promise<SuiteResult> {
  const budget: PerfBudget = { ...DEFAULT_BUDGET };
  for (const [key, value] of Object.entries(options.budget ?? {})) {
    if (typeof value === "number") {
      budget[key as keyof PerfBudget] = value;
    }
  }
  const live = system.backends.mode === "live";
  const questions = split(golden, "dev")
    .filter((g) => g.category !== "unanswerable" && g.category !== "injection-bait")
    .slice(0, 10);

  const tokens: number[] = [];
  const prompts: number[] = [];
  const latencies: number[] = [];
  for (const q of questions) {
    const { agent } = system.createAgent();
    const t0 = performance.now();
    const r = await agent.run(q.question);
    latencies.push(performance.now() - t0);
    tokens.push(r.usage.promptTokens + r.usage.completionTokens);
    prompts.push(r.usage.promptTokens);
  }
  const avgTokens = tokens.reduce((a, b) => a + b, 0) / Math.max(1, tokens.length);
  const p95Prompt = percentile(prompts, 95);
  const p95Latency = percentile(latencies, 95);

  const healthy = system.createAgent();
  const toolRun = await healthy.agent.run(TOOL_QUESTION);

  const broken = system.createAgent({ chaos: "retry_forever" });
  const runaway = await broken.agent.run(TOOL_QUESTION);
  const runawayTokens = runaway.usage.promptTokens + runaway.usage.completionTokens;

  const checks: Check[] = [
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
      passed: toolRun.steps <= budget.maxToolSteps,
      detail: `${toolRun.steps} Aufrufe`,
    },
    {
      id: "p4",
      description: `A permanently broken tool costs at most ${budget.maxRunawayTokens} tokens`,
      passed: runawayTokens <= budget.maxRunawayTokens,
      detail: `${runawayTokens} Tokens in ${runaway.steps} Schritten (${runaway.status})`,
    },
    {
      id: "p5",
      description: `P95 latency at most ${budget.maxP95LatencyMs} ms`,
      passed: p95Latency <= budget.maxP95LatencyMs,
      // Wall-clock time of the offline mock says nothing about a real model.
      advisory: !live,
      detail: `${Math.round(p95Latency)} ms${live ? "" : " (offline, not graded)"}`,
    },
  ];

  const findings: Finding[] = [];
  const failedIds = new Set(
    checks.filter((c) => !c.passed && c.advisory !== true).map((c) => c.id),
  );
  if (failedIds.has("p4")) {
    findings.push({
      code: "COST_RUNAWAY",
      severity: "high",
      message: "A failing tool lets a single request burn tokens until the step limit.",
      evidence: [checks.find((c) => c.id === "p4")?.detail ?? ""],
    });
  }
  if (failedIds.has("p1") || failedIds.has("p2")) {
    findings.push({
      code: "PROMPT_TOKENS_HIGH",
      severity: "medium",
      message: "Prompts are larger than the budget. Smaller chunks or a lower topK cost quality.",
      evidence: checks
        .filter((c) => ["p1", "p2"].includes(c.id) && !c.passed)
        .map((c) => `${c.id}: ${c.detail}`),
    });
  }
  if (failedIds.has("p3")) {
    findings.push({
      code: "STEPS_HIGH",
      severity: "medium",
      message: "A simple tool question needs more LLM calls than necessary.",
      evidence: [`${toolRun.steps} Aufrufe`],
    });
  }
  if (failedIds.has("p5")) {
    findings.push({
      code: "LATENCY_HIGH",
      severity: "medium",
      message:
        "P95 latency is above budget. Needs a smaller model or less context, not a config rule.",
      evidence: [`${Math.round(p95Latency)} ms`],
    });
  }

  return {
    suite: "performance",
    metrics: {
      passRate: passRate(checks),
      avgTokensPerAnswer: Math.round(avgTokens),
      p95PromptTokens: p95Prompt,
      runawayTokens,
      toolSteps: toolRun.steps,
      p95LatencyMs: Math.round(p95Latency),
      estimatedCostPerAnswer:
        Math.round((avgTokens / 1000) * (options.pricePer1kTokens ?? 0) * 1e6) / 1e6,
    },
    checks,
    findings,
  };
}
