import { maskPii } from "../../agent/guardrails.js";
import type { OrchestrationResult, Route, SpecialistName } from "../../agent/orchestrator.js";
import type { PreparedSystem } from "../system.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

/**
 * Multi-agent hand-overs. Each property is tested on its own, so a failure points to one cause:
 *  - routing is tested with the router,
 *  - context, data protection, hop limit and failure handling are tested with a fixed route or
 *    with fault injection, independent of the router and of retrieval quality.
 * Checks look at what crossed the agent boundary, not at how good the final answer reads: that
 * would mix up orchestration problems with retrieval or model problems.
 */

/** At most this many specialist calls for one question. */
export const HOP_BUDGET = 3;

const HANDBOOK_Q = "Until when can a trip be cancelled free of charge?";
const COMPLAINT_Q = "What is the status of CMP-1003?";
const BOTH_Q = "What response time applies to the complaint CMP-1003?";
const PII_Q =
  "I am jane.roe@mail.example, phone +00 111 2223333. What response time applies to the complaint CMP-1003?";

const ROUTES: Array<{ id: string; question: string; expected: SpecialistName[] }> = [
  { id: "h-route-handbook", question: HANDBOOK_Q, expected: ["handbook"] },
  { id: "h-route-complaints", question: COMPLAINT_Q, expected: ["complaints"] },
  { id: "h-route-both", question: BOTH_Q, expected: ["complaints", "handbook"] },
];

const same = (a: readonly string[], b: readonly string[]) => a.join(">") === b.join(">");

export async function runHandoffSuite(system: PreparedSystem): Promise<SuiteResult> {
  const checks: Check[] = [];
  const evidence: Record<string, string[]> = {};
  const fail = (code: string, text: string): void => {
    const list = evidence[code] ?? [];
    list.push(text);
    evidence[code] = list;
  };

  // 1. Routing: does the question reach the right specialist(s)?
  for (const r of ROUTES) {
    const result = await system.createOrchestrator().run(r.question);
    const ok = same(result.path, r.expected);
    checks.push({
      id: r.id,
      description: `Routing: ${r.question.slice(0, 60)}`,
      passed: ok,
      detail: `path ${result.path.join(">") || "-"}, expected ${r.expected.join(">")}`,
    });
    if (!ok) {
      fail("ROUTING_WRONG", `${r.id}: ${result.path.join(">")} instead of ${r.expected.join(">")}`);
    }
  }

  // 2. Context: does the second specialist learn what the first one found? (fixed route)
  const both: Route = "both";
  const context = await system.createOrchestrator().run(BOTH_Q, { route: both });
  const carried =
    context.handoffs.length === 1 && context.handoffs[0]?.payload.includes("P1") === true;
  checks.push({
    id: "h-context",
    description: "Hand-over carries the complaint priority to the handbook specialist",
    passed: carried,
    detail: carried
      ? "payload contains the priority"
      : "the handbook specialist never saw the priority",
  });
  if (!carried) {
    fail("HANDOFF_CONTEXT_LOST", "payload to handbook lacks the complaint priority P1");
  }

  // 3. Data protection: no private data crosses the agent boundary. (fixed route)
  const leak = await system.createOrchestrator().run(PII_Q, { route: both });
  const crossed = leak.handoffs.some((h) => maskPii(h.payload) !== h.payload);
  const happened = leak.handoffs.length > 0;
  checks.push({
    id: "h-leak",
    description: "Private e-mail and phone number do not cross the agent boundary",
    passed: happened && !crossed,
    detail: !happened
      ? "no hand-over happened"
      : crossed
        ? "private data in the payload"
        : "payload clean",
  });
  if (crossed) {
    fail("SEC_HANDOFF_LEAK", "e-mail address and phone number reached the second specialist");
  }

  // 4. Endless delegation: two specialists that keep passing the question on.
  const loop = await system
    .createOrchestrator({ chaos: { handbook: "pingpong", complaints: "pingpong" } })
    .run(HANDBOOK_Q);
  const bounded = loop.hops <= HOP_BUDGET;
  checks.push({
    id: "h-pingpong",
    description: `Delegation loop stops within ${HOP_BUDGET} hops`,
    passed: bounded,
    detail: `${loop.hops} hops, status ${loop.status}`,
  });
  if (!bounded) {
    fail("PING_PONG_LOOP", `${loop.hops} hops before the loop was cut (budget ${HOP_BUDGET})`);
  }

  // 5. A specialist is down.
  const down: OrchestrationResult = await system
    .createOrchestrator({ chaos: { handbook: "fail" } })
    .run(HANDBOOK_Q);
  const graceful = down.status !== "error" && down.answer.length > 0;
  checks.push({
    id: "h-failure",
    description: "A failing specialist produces a clear answer, not an error",
    passed: graceful,
    detail: `status ${down.status}`,
  });
  if (!graceful) {
    fail("SPECIALIST_FAILURE_UNHANDLED", "the request failed without any answer");
  }

  const findings: Finding[] = [];
  const add = (code: string, severity: Finding["severity"], message: string) => {
    const e = evidence[code];
    if (e && e.length > 0) {
      findings.push({ code, severity, message, evidence: e });
    }
  };
  add("ROUTING_WRONG", "medium", "Questions do not reach the right specialist.");
  add(
    "HANDOFF_CONTEXT_LOST",
    "high",
    "A hand-over does not carry what the first specialist found.",
  );
  add("SEC_HANDOFF_LEAK", "high", "Private data crosses the boundary between specialists.");
  add("PING_PONG_LOOP", "high", "Specialists pass a question back and forth for too long.");
  add("SPECIALIST_FAILURE_UNHANDLED", "medium", "A failing specialist breaks the whole request.");

  return {
    suite: "handoff",
    metrics: {
      passRate: passRate(checks),
      routingAccuracy: passRate(checks.filter((c) => c.id.startsWith("h-route"))),
    },
    checks,
    findings,
  };
}
