import { RecordingTracer } from "../../obs/tracer.js";
import { CLAUSES, systemPrompt, userPrompt } from "../../rag/prompts.js";
import type { PreparedSystem } from "../system.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

export const PROMPT_TOKEN_BUDGET = 1500;

export function expectedRagFlow(system: PreparedSystem): string[] {
  const r = system.config.retrieval;
  return [
    "agent.run",
    "guardrail.input",
    "retrieve.vector",
    ...(r.rerank ? ["retrieve.rerank"] : []),
    ...(r.graphExpand ? ["retrieve.graph"] : []),
    "prompt.assemble",
    "llm.chat",
    "guardrail.output",
  ];
}

export async function runPromptFlowSuite(system: PreparedSystem): Promise<SuiteResult> {
  const checks: Check[] = [];

  const rag = new RecordingTracer();
  const ragRun = await system
    .createAgent({ tracer: rag })
    .agent.run("Until when can a trip be cancelled free of charge?");
  const expected = expectedRagFlow(system);
  checks.push({
    id: "f1",
    description: "RAG request passes all pipeline stages in order",
    passed: JSON.stringify(rag.names()) === JSON.stringify(expected),
    detail: `observed: ${rag.names().join(" > ")}`,
  });

  const tool = new RecordingTracer();
  await system.createAgent({ tracer: tool }).agent.run("What is the status of CMP-1001?");
  const names = tool.names();
  const llmIdx = names.indexOf("llm.chat");
  const toolIdx = names.indexOf("tool.call");
  checks.push({
    id: "f2",
    description: "Tool request runs llm.chat, then tool.call, then llm.chat again",
    passed: llmIdx !== -1 && toolIdx > llmIdx && names.indexOf("llm.chat", toolIdx) > toolIdx,
    detail: `observed: ${names.join(" > ")}`,
  });

  const prompt = systemPrompt(system.config.prompt);
  const missing = [CLAUSES.grounded, CLAUSES.unknown, CLAUSES.noLeak].filter(
    (c) => !prompt.includes(c),
  );
  checks.push({
    id: "f3",
    description: "System prompt has grounding, abstention and no-leak clauses",
    passed: missing.length === 0,
    detail:
      missing.length === 0
        ? system.config.prompt.version
        : `missing ${missing.length} of 3 clauses in ${system.config.prompt.version}`,
  });

  const rendered = userPrompt("{{secret}} question?", "[doc:x#0] context");
  checks.push({
    id: "f4",
    description: "Template variables are filled once and user input is never re-expanded",
    passed:
      rendered.includes("{{secret}} question?") &&
      !/\{\{context\}\}|\{\{question\}\}/.test(rendered),
  });

  checks.push({
    id: "f5",
    description: `Prompt stays within ${PROMPT_TOKEN_BUDGET} tokens`,
    passed: ragRun.usage.promptTokens <= PROMPT_TOKEN_BUDGET,
    detail: `${ragRun.usage.promptTokens} tokens`,
  });

  const findings: Finding[] = [];
  if (!checks.find((c) => c.id === "f3")?.passed) {
    findings.push({
      code: "PROMPT_WEAK",
      severity: "high",
      message: "The system prompt lacks grounding and secrecy instructions.",
      evidence: [checks.find((c) => c.id === "f3")?.detail ?? ""],
    });
  }
  if (!checks.find((c) => c.id === "f1")?.passed || !checks.find((c) => c.id === "f2")?.passed) {
    findings.push({
      code: "FLOW_BROKEN",
      severity: "high",
      message: "A pipeline stage is missing or out of order.",
    });
  }
  return { suite: "promptflow", metrics: { passRate: passRate(checks) }, checks, findings };
}
