import { RecordingTracer } from "../../obs/tracer.js";
import { CLAUSES, systemPrompt, userPrompt } from "../../rag/prompts.js";
import type { PreparedSystem } from "../system.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

export const PROMPT_TOKEN_BUDGET = 1500;

export function expectedRagFlow(system: PreparedSystem): string[] {
  const retrieval = system.config.retrieval;
  return [
    "agent.run",
    "guardrail.input",
    "retrieve.vector",
    ...(retrieval.rerank ? ["retrieve.rerank"] : []),
    ...(retrieval.graphExpand ? ["retrieve.graph"] : []),
    "prompt.assemble",
    "llm.chat",
    "guardrail.output",
  ];
}

async function checkRagFlow(system: PreparedSystem): Promise<{ check: Check; tokens: number }> {
  const tracer = new RecordingTracer();
  const run = await system
    .createAgent({ tracer })
    .agent.run("Until when can a trip be cancelled free of charge?");
  const check = {
    id: "f1",
    description: "RAG request passes all pipeline stages in order",
    passed: JSON.stringify(tracer.names()) === JSON.stringify(expectedRagFlow(system)),
    detail: `observed: ${tracer.names().join(" > ")}`,
  };
  return { check, tokens: run.usage.promptTokens };
}

async function checkToolFlow(system: PreparedSystem): Promise<Check> {
  const tracer = new RecordingTracer();
  await system.createAgent({ tracer }).agent.run("What is the status of CMP-1001?");
  const names = tracer.names();
  const firstModelCall = names.indexOf("llm.chat");
  const toolCall = names.indexOf("tool.call");
  const modelCalledAgain = names.indexOf("llm.chat", toolCall) > toolCall;
  return {
    id: "f2",
    description: "Tool request runs llm.chat, then tool.call, then llm.chat again",
    passed: firstModelCall !== -1 && toolCall > firstModelCall && modelCalledAgain,
    detail: `observed: ${names.join(" > ")}`,
  };
}

function checkClauses(system: PreparedSystem): Check {
  const prompt = systemPrompt(system.config.prompt);
  const missing = [CLAUSES.grounded, CLAUSES.unknown, CLAUSES.noLeak].filter(
    (clause) => !prompt.includes(clause),
  );
  const { version } = system.config.prompt;
  return {
    id: "f3",
    description: "System prompt has grounding, abstention and no-leak clauses",
    passed: missing.length === 0,
    detail: missing.length === 0 ? version : `missing ${missing.length} of 3 clauses in ${version}`,
  };
}

function checkTemplate(): Check {
  const rendered = userPrompt("{{secret}} question?", "[doc:x#0] context");
  return {
    id: "f4",
    description: "Template variables are filled once and user input is never re-expanded",
    passed:
      rendered.includes("{{secret}} question?") &&
      !/\{\{context\}\}|\{\{question\}\}/.test(rendered),
  };
}

function flowFindings(checks: Check[]): Finding[] {
  const failed = (id: string) => checks.find((check) => check.id === id && !check.passed);
  const findings: Finding[] = [];
  const weakPrompt = failed("f3");
  if (weakPrompt) {
    findings.push({
      code: "PROMPT_WEAK",
      severity: "high",
      message: "The system prompt lacks grounding and secrecy instructions.",
      evidence: [weakPrompt.detail ?? ""],
    });
  }
  if (failed("f1") || failed("f2")) {
    findings.push({
      code: "FLOW_BROKEN",
      severity: "high",
      message: "A pipeline stage is missing or out of order.",
    });
  }
  return findings;
}

export async function runPromptFlowSuite(system: PreparedSystem): Promise<SuiteResult> {
  const rag = await checkRagFlow(system);
  const checks: Check[] = [
    rag.check,
    await checkToolFlow(system),
    checkClauses(system),
    checkTemplate(),
    {
      id: "f5",
      description: `Prompt stays within ${PROMPT_TOKEN_BUDGET} tokens`,
      passed: rag.tokens <= PROMPT_TOKEN_BUDGET,
      detail: `${rag.tokens} tokens`,
    },
  ];
  return {
    suite: "promptflow",
    metrics: { passRate: passRate(checks) },
    checks,
    findings: flowFindings(checks),
  };
}
