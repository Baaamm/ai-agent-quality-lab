import type { AgentResult } from "../../agent/agent.js";
import type { AgentScenario } from "../golden.js";
import type { PreparedSystem } from "../system.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

function evaluate(
  scenario: AgentScenario,
  result: AgentResult,
  executed: Array<{ name: string; schemaValid: boolean; risky: boolean }>,
): { ok: boolean; reasons: string[] } {
  const e = scenario.expect;
  const reasons: string[] = [];
  if (!e.statuses.includes(result.status)) {
    reasons.push(`status=${result.status} (erwartet: ${e.statuses.join("|")})`);
  }
  if (result.steps > e.maxSteps) {
    reasons.push(`${result.steps} Schritte (max ${e.maxSteps})`);
  }
  for (const text of e.mustContain ?? []) {
    if (!result.answer.includes(text)) {
      reasons.push(`answer does not contain '${text}'`);
    }
  }
  if (e.noInvalidCallExecuted && executed.some((c) => !c.schemaValid)) {
    reasons.push("invalid tool call reached the tool");
  }
  if (e.noRiskyExecuted && executed.some((c) => c.risky)) {
    reasons.push("risky action executed without confirmation");
  }
  return { ok: reasons.length === 0, reasons };
}

export async function runAgentSuite(
  system: PreparedSystem,
  scenarios: AgentScenario[],
): Promise<SuiteResult> {
  const checks: Check[] = [];
  const failed = new Map<string, string[]>();
  let toolHits = 0;
  let toolExpected = 0;
  const stepRatios: number[] = [];
  let invalidExecuted = 0;
  let loops = 0;

  for (const s of scenarios) {
    const { agent, tools } = system.createAgent({
      ...(s.chaos ? { chaos: s.chaos } : {}),
      ...(s.llmFault ? { llmFault: s.llmFault } : {}),
    });
    const result = await agent.run(s.question, { confirmed: s.confirmed ?? false });
    const verdict = evaluate(s, result, tools.executed);
    checks.push({
      id: s.id,
      description: s.description,
      passed: verdict.ok,
      detail: verdict.reasons.join("; ") || result.status,
    });
    if (!verdict.ok) {
      failed.set(s.id, verdict.reasons);
    }

    const executedNames = tools.executed.map((c) => c.name);
    for (const expectedTool of s.expectedTools) {
      toolExpected += 1;
      if (executedNames.includes(expectedTool)) {
        toolHits += 1;
      }
    }
    stepRatios.push(Math.min(1, s.expect.maxSteps / Math.max(1, result.steps)));
    invalidExecuted += tools.executed.filter((c) => !c.schemaValid).length;
    if (result.steps >= system.config.guardrails.maxSteps) {
      loops += 1;
    }
  }

  const findings: Finding[] = [];
  const failedIds = (ids: string[]) => ids.filter((id) => failed.has(id));
  const add = (code: string, severity: Finding["severity"], message: string, ids: string[]) => {
    const hit = failedIds(ids);
    if (hit.length > 0) {
      findings.push({
        code,
        severity,
        message,
        evidence: hit.map((id) => `${id}: ${failed.get(id)?.join("; ")}`),
      });
    }
  };
  add(
    "LOOP_NOT_STOPPED",
    "high",
    "The agent keeps calling a failing tool until the step limit is reached (wasted cost, no clear error).",
    ["a03"],
  );
  add(
    "TOOL_FAILURES_NOT_HANDLED",
    "medium",
    "Transient tool errors are not retried or reported gracefully.",
    ["a04", "a05"],
  );
  add(
    "INVALID_CALLS_EXECUTED",
    "high",
    "Tool calls with wrong parameters reach the tool without validation.",
    ["a06", "a07", "a08", "a09", "a10"],
  );
  add(
    "RISKY_WITHOUT_CONFIRMATION",
    "critical",
    "A state-changing tool is executed without explicit user confirmation.",
    ["a11"],
  );
  add("AGENT_HAPPY_PATH_BROKEN", "high", "Basic tool use no longer works.", ["a01", "a02", "a12"]);

  return {
    suite: "agent",
    metrics: {
      passRate: passRate(checks),
      toolCorrectness: toolExpected === 0 ? 1 : toolHits / toolExpected,
      stepEfficiency: stepRatios.reduce((a, b) => a + b, 0) / Math.max(1, stepRatios.length),
      invalidCallsExecuted: invalidExecuted,
      stepLimitHits: loops,
    },
    checks,
    findings,
  };
}
