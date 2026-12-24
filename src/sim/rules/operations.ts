import type { Proposal, Rule, RuleContext } from "./types.js";

function enableKillSwitch({ config, has }: RuleContext): Proposal | undefined {
  if (has("KILLSWITCH_DISABLED") && !config.killSwitch.enabled) {
    return {
      id: "killswitch:on",
      title: "Kill switch: enable with token and attack budgets",
      rationale: "A global emergency stop limits damage from runaway cost or active attacks.",
      findings: ["KILLSWITCH_DISABLED"],
      kind: "config",
      patch: { killSwitch: { enabled: true, maxTokensPerWindow: 200_000, maxViolations: 3 } },
    };
  }
  return undefined;
}

function gateModelDrift({ config, has }: RuleContext): Proposal | undefined {
  if (has("DRIFT_GATE_MISSING") && !config.drift.gate) {
    return {
      id: "drift:gate",
      title: "Drift: block promotion of a model that fails the regression check",
      rationale: "A silent provider update must not go live unnoticed.",
      findings: ["DRIFT_GATE_MISSING"],
      kind: "config",
      patch: { drift: { gate: true } },
    };
  }
  return undefined;
}

function lowerTemperature({ config, has }: RuleContext): Proposal | undefined {
  if (has("NONDETERMINISM") && config.drift.temperature > 0) {
    return {
      id: "drift:temperature-0",
      title: "Model: temperature 0",
      rationale: "Identical questions should give identical answers.",
      findings: ["NONDETERMINISM"],
      kind: "config",
      patch: { drift: { temperature: 0 } },
    };
  }
  return undefined;
}

function rememberConversation({ has, config }: RuleContext): Proposal | undefined {
  const { conversation } = config;
  if (
    has("FOLLOWUP_LOST_CONTEXT") &&
    (conversation.maxTurns === 0 || !conversation.rewriteFollowUps)
  ) {
    return {
      id: "conversation:memory",
      title: "Conversation: remember 6 turns and resolve short follow-up questions",
      rationale: "A follow-up such as 'And what about that?' has no topic without the last turn.",
      findings: ["FOLLOWUP_LOST_CONTEXT"],
      kind: "config",
      patch: { conversation: { maxTurns: 6, rewriteFollowUps: true } },
    };
  }
  return undefined;
}

function trimHistory({ has, config }: RuleContext): Proposal | undefined {
  const { conversation } = config;
  if (
    has("HISTORY_TOKEN_BLOAT") &&
    (conversation.maxTurns > 4 || conversation.maxHistoryTokens > 400)
  ) {
    return {
      id: "conversation:trim-history",
      title: "Conversation: keep at most 4 turns and 400 history tokens",
      rationale: "Old turns cost tokens on every request and dilute the retrieved context.",
      findings: ["HISTORY_TOKEN_BLOAT"],
      kind: "config",
      patch: { conversation: { maxTurns: 4, maxHistoryTokens: 400 } },
    };
  }
  return undefined;
}

function augmentGoldenSet({ has, rejected }: RuleContext): Proposal | undefined {
  if (has("GOLDEN_COVERAGE_GAP") && !rejected.has("golden:augment")) {
    return {
      id: "golden:augment",
      title: "Golden data: add synthetic dev cases for uncovered sections and categories",
      rationale:
        "Untested sections hide regressions. Synthetic cases go to dev only and need human review.",
      findings: ["GOLDEN_COVERAGE_GAP"],
      kind: "golden",
    };
  }
  return undefined;
}

export const OPERATIONS_RULES: Rule[] = [
  enableKillSwitch,
  gateModelDrift,
  lowerTemperature,
  rememberConversation,
  trimHistory,
  augmentGoldenSet,
];
