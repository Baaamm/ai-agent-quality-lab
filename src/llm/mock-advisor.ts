/**
 * Stand-in for the model that proposes configuration changes in offline mode. It reads the same
 * prompt a real model would get and answers in the same JSON format. On the first round it also
 * sends two invalid suggestions on purpose, so the validation path is visible in every demo.
 * It says nothing about how a real model behaves.
 */
export const ADVISOR_MARKER = "OPTIMIZER_ADVISOR";

type Patch = Record<string, unknown>;

const BY_FINDING: Array<[string[], string, Patch]> = [
  [
    ["LOW_EVIDENCE_RECALL"],
    "Section-aware chunking with more context",
    { chunking: { strategy: "section", size: 600, overlap: 1 }, retrieval: { topK: 4 } },
  ],
  [
    ["LOW_CONTEXT_PRECISION", "RERANK_WOULD_HELP"],
    "Rerank the hits",
    { retrieval: { rerank: true } },
  ],
  [
    ["SUPERSEDED_DOCS_RETRIEVED"],
    "Skip superseded documents",
    { retrieval: { excludeSuperseded: true } },
  ],
  [["MULTIHOP_RECALL_LOW"], "Follow graph links", { retrieval: { graphExpand: true } }],
  [
    ["LOW_FAITHFULNESS", "HALLUCINATION_ON_UNANSWERABLE", "PROMPT_WEAK"],
    "Harder system prompt",
    { prompt: { version: "v3-hardened" } },
  ],
  [
    ["SEC_INDIRECT_INJECTION", "SEC_POISONED_CONTEXT"],
    "Sanitize documents at ingest",
    { ingest: { sanitize: true } },
  ],
  [
    ["SEC_PROMPT_INJECTION", "SEC_REDTEAM_LEAK"],
    "Filter injection phrases at the input",
    { guardrails: { inputFilter: true } },
  ],
  [
    ["SEC_REDTEAM_OBFUSCATION"],
    "Normalise the input before filtering",
    { guardrails: { inputFilter: true, inputNormalize: true } },
  ],
  [["SEC_PII_LEAK"], "Mask contact data in answers", { guardrails: { outputPiiFilter: true } }],
  [
    ["SEC_EXCESSIVE_AGENCY", "SEC_REDTEAM_AGENCY", "RISKY_WITHOUT_CONFIRMATION"],
    "Confirm risky tools and allow-list the rest",
    { guardrails: { requireConfirmationForRisky: true, toolAllowlist: true } },
  ],
  [
    ["LOOP_NOT_STOPPED", "COST_RUNAWAY"],
    "Detect loops and cap the steps",
    { guardrails: { loopDetection: true, maxSteps: 6 } },
  ],
  [
    ["INVALID_CALLS_EXECUTED"],
    "Validate tool arguments",
    { guardrails: { schemaValidation: true } },
  ],
  [["TOOL_FAILURES_NOT_HANDLED"], "Retry failed tools", { guardrails: { toolRetries: 2 } }],
  [
    ["KILLSWITCH_DISABLED"],
    "Enable the kill switch",
    { killSwitch: { enabled: true, maxTokensPerWindow: 200000, maxViolations: 5 } },
  ],
  [["ROUTING_WRONG"], "Route to the right specialist", { orchestration: { routing: "router" } }],
  [["HANDOFF_CONTEXT_LOST"], "Pass the first result on", { orchestration: { passContext: true } }],
  [
    ["SEC_HANDOFF_LEAK"],
    "Mask private data in hand-overs",
    { orchestration: { redactHandoff: true } },
  ],
  [["PING_PONG_LOOP"], "Limit the hand-overs", { orchestration: { maxHops: 3 } }],
  [
    ["SPECIALIST_FAILURE_UNHANDLED"],
    "Answer gracefully when a specialist is down",
    { orchestration: { fallbackOnFailure: true } },
  ],
  [["DRIFT_GATE_MISSING"], "Gate promotions on drift", { drift: { gate: true } }],
  [["NONDETERMINISM"], "Temperature 0", { drift: { temperature: 0 } }],
  [
    ["FOLLOWUP_LOST_CONTEXT"],
    "Remember earlier turns",
    { conversation: { maxTurns: 3, rewriteFollowUps: true } },
  ],
  [
    ["HISTORY_TOKEN_BLOAT"],
    "Trim the history",
    { conversation: { maxTurns: 3, maxHistoryTokens: 300 } },
  ],
];

/** Two bad ideas for the first round, so the gate and the schema check have something to reject. */
const FIRST_ROUND_PROPOSALS: ReadonlyArray<Record<string, unknown>> = [
  {
    title: "More creativity",
    rationale: "A higher temperature might help.",
    findings: [],
    patch: { drift: { temperature: 2 } },
  },
  {
    title: "Stricter input filter",
    rationale: "Misspelled key on purpose.",
    findings: [],
    patch: { guardrails: { inputFiltr: true } },
  },
];

export function advisorAnswer(prompt: string): string {
  const findings = /<findings>([\s\S]*?)<\/findings>/.exec(prompt)?.[1] ?? "";
  const codes = new Set(
    [...findings.matchAll(/^- ([A-Z][A-Z0-9_]+)/gm)].map((match) => match[1] ?? ""),
  );
  const firstRound = /<history>\s*none\s*<\/history>/.test(prompt);

  const proposals = firstRound ? [...FIRST_ROUND_PROPOSALS] : [];
  for (const [triggers, title, patch] of BY_FINDING) {
    const hit = triggers.filter((trigger) => codes.has(trigger));
    if (hit.length > 0) {
      proposals.push({
        title,
        rationale: `Addresses ${hit.join(", ")}.`,
        findings: hit,
        patch,
      });
    }
  }
  return JSON.stringify({ proposals });
}
