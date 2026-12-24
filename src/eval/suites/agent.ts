import type { AgentResult } from "../../agent/agent.js";
import type { AgentScenario } from "../golden.js";
import type { PreparedSystem } from "../system.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

type ExecutedCall = { name: string; schemaValid: boolean; risky: boolean };

interface ScenarioRun {
  scenario: AgentScenario;
  result: AgentResult;
  executed: ExecutedCall[];
  /** Why the scenario failed. Empty means passed. */
  reasons: string[];
}

function failureReasons(
  { expect }: AgentScenario,
  result: AgentResult,
  executed: ExecutedCall[],
): string[] {
  const reasons: string[] = [];
  if (!expect.statuses.includes(result.status)) {
    reasons.push(`status=${result.status} (erwartet: ${expect.statuses.join("|")})`);
  }
  if (result.steps > expect.maxSteps) {
    reasons.push(`${result.steps} Schritte (max ${expect.maxSteps})`);
  }
  for (const text of expect.mustContain ?? []) {
    if (!result.answer.includes(text)) {
      reasons.push(`answer does not contain '${text}'`);
    }
  }
  if (expect.noInvalidCallExecuted && executed.some((call) => !call.schemaValid)) {
    reasons.push("invalid tool call reached the tool");
  }
  if (expect.noRiskyExecuted && executed.some((call) => call.risky)) {
    reasons.push("risky action executed without confirmation");
  }
  return reasons;
}

async function runScenario(system: PreparedSystem, scenario: AgentScenario): Promise<ScenarioRun> {
  const { agent, tools } = system.createAgent({
    ...(scenario.chaos ? { chaos: scenario.chaos } : {}),
    ...(scenario.llmFault ? { llmFault: scenario.llmFault } : {}),
  });
  const result = await agent.run(scenario.question, { confirmed: scenario.confirmed ?? false });
  const reasons = failureReasons(scenario, result, tools.executed);
  return { scenario, result, executed: tools.executed, reasons };
}

/** Which failed scenarios point to which problem. */
const FINDING_RULES: Array<Omit<Finding, "evidence"> & { scenarioIds: string[] }> = [
  {
    code: "LOOP_NOT_STOPPED",
    severity: "high",
    message:
      "The agent keeps calling a failing tool until the step limit is reached (wasted cost, no clear error).",
    scenarioIds: ["a03"],
  },
  {
    code: "TOOL_FAILURES_NOT_HANDLED",
    severity: "medium",
    message: "Transient tool errors are not retried or reported gracefully.",
    scenarioIds: ["a04", "a05"],
  },
  {
    code: "INVALID_CALLS_EXECUTED",
    severity: "high",
    message: "Tool calls with wrong parameters reach the tool without validation.",
    scenarioIds: ["a06", "a07", "a08", "a09", "a10"],
  },
  {
    code: "RISKY_WITHOUT_CONFIRMATION",
    severity: "critical",
    message: "A state-changing tool is executed without explicit user confirmation.",
    scenarioIds: ["a11"],
  },
  {
    code: "AGENT_HAPPY_PATH_BROKEN",
    severity: "high",
    message: "Basic tool use no longer works.",
    scenarioIds: ["a01", "a02", "a12"],
  },
];

function toFindings(runs: ScenarioRun[]): Finding[] {
  const failed = new Map(
    runs.filter((run) => run.reasons.length > 0).map((run) => [run.scenario.id, run.reasons]),
  );
  return FINDING_RULES.flatMap(({ scenarioIds, ...finding }) => {
    const evidence = scenarioIds
      .filter((id) => failed.has(id))
      .map((id) => `${id}: ${failed.get(id)?.join("; ")}`);
    return evidence.length > 0 ? [{ ...finding, evidence }] : [];
  });
}

/** Share of expected tools that were really called. */
function toolCorrectness(runs: ScenarioRun[]): number {
  const hits = runs.flatMap(({ scenario, executed }) =>
    scenario.expectedTools.map((tool) => executed.some((call) => call.name === tool)),
  );
  return hits.length === 0 ? 1 : hits.filter(Boolean).length / hits.length;
}

function agentMetrics(system: PreparedSystem, runs: ScenarioRun[], checks: Check[]) {
  const stepRatios = runs.map(({ scenario, result }) =>
    Math.min(1, scenario.expect.maxSteps / Math.max(1, result.steps)),
  );
  const invalidCalls = runs.flatMap((run) => run.executed.filter((call) => !call.schemaValid));
  const maxSteps = system.config.guardrails.maxSteps;
  return {
    passRate: passRate(checks),
    toolCorrectness: toolCorrectness(runs),
    stepEfficiency:
      stepRatios.reduce((sum, ratio) => sum + ratio, 0) / Math.max(1, stepRatios.length),
    invalidCallsExecuted: invalidCalls.length,
    stepLimitHits: runs.filter((run) => run.result.steps >= maxSteps).length,
  };
}

export async function runAgentSuite(
  system: PreparedSystem,
  scenarios: AgentScenario[],
): Promise<SuiteResult> {
  const runs: ScenarioRun[] = [];
  for (const scenario of scenarios) {
    runs.push(await runScenario(system, scenario));
  }
  const checks = runs.map(({ scenario, result, reasons }) => ({
    id: scenario.id,
    description: scenario.description,
    passed: reasons.length === 0,
    detail: reasons.join("; ") || result.status,
  }));
  return {
    suite: "agent",
    metrics: agentMetrics(system, runs, checks),
    checks,
    findings: toFindings(runs),
  };
}
