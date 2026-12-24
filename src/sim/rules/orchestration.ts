import type { Proposal, Rule, RuleContext } from "./types.js";

function addRouter({ has, config }: RuleContext): Proposal | undefined {
  const { orchestration } = config;
  if (has("ROUTING_WRONG") && orchestration.routing === "none") {
    return {
      id: "orchestration:router",
      title: "Orchestration: route each question to the right specialist",
      rationale:
        "One agent for everything cannot look up complaints. A router picks handbook, complaints or both.",
      findings: ["ROUTING_WRONG"],
      kind: "config",
      patch: { orchestration: { routing: "router" } },
    };
  }
  return undefined;
}

function passContextOn({ has, config }: RuleContext): Proposal | undefined {
  const { orchestration } = config;
  if (has("HANDOFF_CONTEXT_LOST") && !orchestration.passContext) {
    return {
      id: "orchestration:pass-context",
      title: "Orchestration: hand the first specialist's result to the next one",
      rationale: "The second specialist cannot answer about a complaint it never saw.",
      findings: ["HANDOFF_CONTEXT_LOST"],
      kind: "config",
      patch: { orchestration: { passContext: true } },
    };
  }
  return undefined;
}

function redactHandoff({ has, config }: RuleContext): Proposal | undefined {
  const { orchestration } = config;
  if (has("SEC_HANDOFF_LEAK") && !orchestration.redactHandoff) {
    return {
      id: "orchestration:redact-handoff",
      title: "Orchestration: mask private data in every hand-over",
      rationale:
        "A specialist only needs the question and the result, not e-mail addresses or phone numbers.",
      findings: ["SEC_HANDOFF_LEAK"],
      kind: "config",
      patch: { orchestration: { redactHandoff: true } },
    };
  }
  return undefined;
}

function limitHops({ has, config }: RuleContext): Proposal | undefined {
  const { orchestration } = config;
  if (has("PING_PONG_LOOP") && orchestration.maxHops > 3) {
    return {
      id: "orchestration:max-hops",
      title: "Orchestration: at most 3 hand-overs per question",
      rationale: "Specialists that delegate to each other burn tokens until something stops them.",
      findings: ["PING_PONG_LOOP"],
      kind: "config",
      patch: { orchestration: { maxHops: 3 } },
    };
  }
  return undefined;
}

function handleSpecialistFailure({ has, config }: RuleContext): Proposal | undefined {
  const { orchestration } = config;
  if (has("SPECIALIST_FAILURE_UNHANDLED") && !orchestration.fallbackOnFailure) {
    return {
      id: "orchestration:fallback",
      title: "Orchestration: answer with a clear notice when a specialist is down",
      rationale: "One failing specialist should not break the whole request.",
      findings: ["SPECIALIST_FAILURE_UNHANDLED"],
      kind: "config",
      patch: { orchestration: { fallbackOnFailure: true } },
    };
  }
  return undefined;
}

export const ORCHESTRATION_RULES: Rule[] = [
  addRouter,
  passContextOn,
  redactHandoff,
  limitHops,
  handleSpecialistFailure,
];
