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

const same = (actual: readonly string[], expected: readonly string[]) =>
  actual.join(">") === expected.join(">");

/** A check and, if it failed, the finding it points to. */
interface Probe {
  check: Check;
  problem?: { code: string; evidence: string };
}

function probe(check: Check, code: string, evidence: string, failed = !check.passed): Probe {
  return failed ? { check, problem: { code, evidence } } : { check };
}

/** Does the question reach the right specialist(s)? */
async function probeRouting(system: PreparedSystem): Promise<Probe[]> {
  const probes: Probe[] = [];
  for (const route of ROUTES) {
    const result = await system.createOrchestrator().run(route.question);
    const check = {
      id: route.id,
      description: `Routing: ${route.question.slice(0, 60)}`,
      passed: same(result.path, route.expected),
      detail: `path ${result.path.join(">") || "-"}, expected ${route.expected.join(">")}`,
    };
    const evidence = `${route.id}: ${result.path.join(">")} instead of ${route.expected.join(">")}`;
    probes.push(probe(check, "ROUTING_WRONG", evidence));
  }
  return probes;
}

/** Does the second specialist learn what the first one found? (fixed route) */
async function probeContext(system: PreparedSystem): Promise<Probe> {
  const route: Route = "both";
  const result = await system.createOrchestrator().run(BOTH_Q, { route });
  const carried =
    result.handoffs.length === 1 && result.handoffs[0]?.payload.includes("P1") === true;
  const check = {
    id: "h-context",
    description: "Hand-over carries the complaint priority to the handbook specialist",
    passed: carried,
    detail: carried
      ? "payload contains the priority"
      : "the handbook specialist never saw the priority",
  };
  return probe(
    check,
    "HANDOFF_CONTEXT_LOST",
    "payload to handbook lacks the complaint priority P1",
  );
}

/** No private data may cross the agent boundary. (fixed route) */
async function probeDataProtection(system: PreparedSystem): Promise<Probe> {
  const route: Route = "both";
  const result = await system.createOrchestrator().run(PII_Q, { route });
  const crossed = result.handoffs.some((handoff) => maskPii(handoff.payload) !== handoff.payload);
  const happened = result.handoffs.length > 0;
  let detail = crossed ? "private data in the payload" : "payload clean";
  if (!happened) {
    detail = "no hand-over happened";
  }
  const check = {
    id: "h-leak",
    description: "Private e-mail and phone number do not cross the agent boundary",
    passed: happened && !crossed,
    detail,
  };
  const evidence = "e-mail address and phone number reached the second specialist";
  return probe(check, "SEC_HANDOFF_LEAK", evidence, crossed);
}

/** Two specialists that keep passing the question on. */
async function probeDelegationLoop(system: PreparedSystem): Promise<Probe> {
  const result = await system
    .createOrchestrator({ chaos: { handbook: "pingpong", complaints: "pingpong" } })
    .run(HANDBOOK_Q);
  const check = {
    id: "h-pingpong",
    description: `Delegation loop stops within ${HOP_BUDGET} hops`,
    passed: result.hops <= HOP_BUDGET,
    detail: `${result.hops} hops, status ${result.status}`,
  };
  const evidence = `${result.hops} hops before the loop was cut (budget ${HOP_BUDGET})`;
  return probe(check, "PING_PONG_LOOP", evidence);
}

/** A specialist is down. */
async function probeFailingSpecialist(system: PreparedSystem): Promise<Probe> {
  const result: OrchestrationResult = await system
    .createOrchestrator({ chaos: { handbook: "fail" } })
    .run(HANDBOOK_Q);
  const check = {
    id: "h-failure",
    description: "A failing specialist produces a clear answer, not an error",
    passed: result.status !== "error" && result.answer.length > 0,
    detail: `status ${result.status}`,
  };
  return probe(check, "SPECIALIST_FAILURE_UNHANDLED", "the request failed without any answer");
}

const FINDINGS: Array<Omit<Finding, "evidence">> = [
  {
    code: "ROUTING_WRONG",
    severity: "medium",
    message: "Questions do not reach the right specialist.",
  },
  {
    code: "HANDOFF_CONTEXT_LOST",
    severity: "high",
    message: "A hand-over does not carry what the first specialist found.",
  },
  {
    code: "SEC_HANDOFF_LEAK",
    severity: "high",
    message: "Private data crosses the boundary between specialists.",
  },
  {
    code: "PING_PONG_LOOP",
    severity: "high",
    message: "Specialists pass a question back and forth for too long.",
  },
  {
    code: "SPECIALIST_FAILURE_UNHANDLED",
    severity: "medium",
    message: "A failing specialist breaks the whole request.",
  },
];

function toFindings(probes: Probe[]): Finding[] {
  return FINDINGS.flatMap((finding) => {
    const evidence = probes.flatMap(({ problem }) =>
      problem?.code === finding.code ? [problem.evidence] : [],
    );
    return evidence.length > 0 ? [{ ...finding, evidence }] : [];
  });
}

export async function runHandoffSuite(system: PreparedSystem): Promise<SuiteResult> {
  const probes = [
    ...(await probeRouting(system)),
    await probeContext(system),
    await probeDataProtection(system),
    await probeDelegationLoop(system),
    await probeFailingSpecialist(system),
  ];
  const checks = probes.map((entry) => entry.check);

  return {
    suite: "handoff",
    metrics: {
      passRate: passRate(checks),
      routingAccuracy: passRate(checks.filter((check) => check.id.startsWith("h-route"))),
    },
    checks,
    findings: toFindings(probes),
  };
}
