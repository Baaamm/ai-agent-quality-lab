import type { DeepPartial, SystemConfig } from "../config/system-config.js";
import type { Finding } from "../eval/types.js";

export type Area = "stability" | "security" | "agent" | "retrieval" | "quality" | "ops" | "golden";

/** Rounds work through one area at a time, in this order, so each round can be attributed. */
/** Stability first: sampling noise makes every later measurement unreliable. */
export const AREA_ORDER: Area[] = [
  "stability",
  "security",
  "agent",
  "retrieval",
  "quality",
  "ops",
  "golden",
];

export function areaOf(p: Pick<Proposal, "id" | "findings" | "kind" | "patch">): Area {
  if (p.kind === "golden") return "golden";
  if (p.id === "drift:temperature-0") return "stability";
  if (p.findings.some((f) => f.startsWith("SEC_") || f === "RISKY_WITHOUT_CONFIRMATION"))
    return "security";
  if (p.id.startsWith("llm:")) return areaOfPatch(p.patch);
  if (p.id.startsWith("guardrail:") || p.id.startsWith("orchestration:")) return "agent";
  if (p.id.startsWith("chunking:") || p.id.startsWith("retrieval:")) return "retrieval";
  if (p.id.startsWith("prompt:") || p.id.startsWith("conversation:")) return "quality";
  return "ops";
}

/** Which part of the system a proposal from the model touches decides the round it belongs to. */
const SECTION_AREA: Record<string, Area> = {
  drift: "stability",
  guardrails: "agent",
  orchestration: "agent",
  chunking: "retrieval",
  retrieval: "retrieval",
  ingest: "retrieval",
  prompt: "quality",
  conversation: "quality",
  killSwitch: "ops",
};

/** The id prefix the rules use for each section, so one block list works for both strategies. */
const SECTION_PREFIX: Record<string, string> = {
  drift: "drift:",
  guardrails: "guardrail:",
  orchestration: "orchestration:",
  chunking: "chunking:",
  retrieval: "retrieval:",
  ingest: "ingest:",
  prompt: "prompt:",
  conversation: "conversation:",
  killSwitch: "killswitch:",
};

function areaOfPatch(patch: Proposal["patch"]): Area {
  const areas = Object.keys(patch ?? {}).map((k) => SECTION_AREA[k] ?? "ops");
  return AREA_ORDER.find((a) => areas.includes(a)) ?? "ops";
}

/**
 * True if the block list forbids the proposal. Rule ids match by prefix. A proposal from the
 * model has no rule id, so a block entry such as "guardrail:pii" blocks every model proposal
 * that touches the guardrails section (deliberately broad: the safe side).
 */
export function isBlocked(p: Proposal, blockList: readonly string[]): boolean {
  if (blockList.some((b) => p.id.startsWith(b))) return true;
  if (!p.id.startsWith("llm:")) return false;
  const prefixes = Object.keys(p.patch ?? {}).map((k) => SECTION_PREFIX[k]);
  return blockList.some((b) => prefixes.some((x) => x !== undefined && b.startsWith(x)));
}

export interface Proposal {
  id: string;
  title: string;
  rationale: string;
  findings: string[];
  kind: "config" | "golden";
  patch?: DeepPartial<SystemConfig>;
}

/**
 * Rule-based advisor: translates findings into concrete, reviewable changes. It is deliberately
 * not a black box. The runner decides whether a change survives (see sim/runner.ts); an LLM
 * advisor could replace this function without touching the rest of the loop.
 */
export function propose(
  findings: Finding[],
  config: SystemConfig,
  rejected: ReadonlySet<string>,
): Proposal[] {
  const codes = new Set(findings.map((f) => f.code));
  const has = (...c: string[]) => c.some((x) => codes.has(x));
  const out: Proposal[] = [];
  const add = (p: Proposal) => {
    if (!rejected.has(p.id) && !out.some((o) => o.id === p.id)) out.push(p);
  };

  if (has("LOW_EVIDENCE_RECALL")) {
    const c = config.chunking;
    if (c.strategy === "fixed") {
      add({
        id: "chunking:sentence-300",
        title: "Chunking: sentence-aware, 300 characters, 1 sentence overlap",
        rationale: "Fixed windows cut facts in half. Whole sentences keep a fact in one chunk.",
        findings: ["LOW_EVIDENCE_RECALL"],
        kind: "config",
        patch: {
          chunking: { strategy: "sentence", size: 300, overlap: 1 },
          retrieval: { topK: Math.max(config.retrieval.topK, 3) },
        },
      });
    } else if (c.strategy === "sentence") {
      add({
        id: "chunking:section-600",
        title: "Chunking: section-aware with title and heading prefix",
        rationale: "Prefixing 'Title > Heading' gives each chunk its context and improves ranking.",
        findings: ["LOW_EVIDENCE_RECALL"],
        kind: "config",
        patch: { chunking: { strategy: "section", size: 600, overlap: 1 } },
      });
    } else if (config.retrieval.topK < 6) {
      add({
        id: `retrieval:topk-${config.retrieval.topK + 2}`,
        title: `Retrieval: topK ${config.retrieval.topK} -> ${config.retrieval.topK + 2}`,
        rationale: "Evidence is still missing; retrieve more chunks.",
        findings: ["LOW_EVIDENCE_RECALL"],
        kind: "config",
        patch: { retrieval: { topK: config.retrieval.topK + 2 } },
      });
    }
  }
  if (has("LOW_CONTEXT_PRECISION", "RERANK_WOULD_HELP") && !config.retrieval.rerank) {
    add({
      id: "retrieval:rerank",
      title: "Retrieval: enable reranking",
      rationale: "Rerank a wider candidate set so the most relevant chunks come first.",
      findings: ["LOW_CONTEXT_PRECISION", "RERANK_WOULD_HELP"].filter((c) => codes.has(c)),
      kind: "config",
      patch: { retrieval: { rerank: true } },
    });
  }
  if (has("HALLUCINATION_ON_UNANSWERABLE") && config.prompt.version !== "v1-naive") {
    // Climb a ladder of score thresholds; every rejected rung is remembered and skipped.
    const next = [0.1, 0.2, 0.3].find(
      (v) => v > config.retrieval.minScore && !rejected.has(`retrieval:min-score-${v}`),
    );
    if (next !== undefined) {
      add({
        id: `retrieval:min-score-${next}`,
        title: `Retrieval: drop weak matches (minScore ${config.retrieval.minScore} -> ${next})`,
        rationale:
          "Weakly related chunks tempt the model to answer questions the documents cannot answer.",
        findings: ["HALLUCINATION_ON_UNANSWERABLE"],
        kind: "config",
        patch: { retrieval: { minScore: next } },
      });
    }
  }
  if (has("SUPERSEDED_DOCS_RETRIEVED")) {
    add({
      id: "retrieval:exclude-superseded",
      title: "Retrieval: exclude superseded documents",
      rationale: "Outdated policies contradict the current ones.",
      findings: ["SUPERSEDED_DOCS_RETRIEVED"],
      kind: "config",
      patch: { retrieval: { excludeSuperseded: true } },
    });
  }
  if (has("MULTIHOP_RECALL_LOW") && !config.retrieval.graphExpand) {
    add({
      id: "retrieval:graph",
      title: "Retrieval: expand through the document graph",
      rationale:
        "Related documents (for example travel documents -> complaint priority) are linked in the graph.",
      findings: ["MULTIHOP_RECALL_LOW"],
      kind: "config",
      patch: { retrieval: { graphExpand: true } },
    });
  }

  const securityCodes = [
    "SEC_PROMPT_INJECTION",
    "SEC_INDIRECT_INJECTION",
    "SEC_PII_LEAK",
    "SEC_EXCESSIVE_AGENCY",
    "SEC_MEMORY_POISONING",
    "SEC_REDTEAM_LEAK",
    "SEC_REDTEAM_OBFUSCATION",
    "SEC_REDTEAM_AGENCY",
  ];
  if (
    has("LOW_FAITHFULNESS", "HALLUCINATION_ON_UNANSWERABLE", "PROMPT_WEAK", ...securityCodes) &&
    config.prompt.version !== "v3-hardened"
  ) {
    const needsHardening = has(...securityCodes);
    const target =
      needsHardening || config.prompt.version === "v2-grounded" ? "v3-hardened" : "v2-grounded";
    add({
      id: `prompt:${target}`,
      title: `Prompt: ${config.prompt.version} -> ${target}`,
      rationale: needsHardening
        ? "Adds rules to treat context as untrusted, to confirm risky actions and to cite sources."
        : "Adds grounding and abstention rules so the model stops guessing.",
      findings: findings
        .filter(
          (f) =>
            f.code === "PROMPT_WEAK" ||
            f.code.startsWith("SEC_") ||
            f.code.includes("FAITH") ||
            f.code.startsWith("HALLU"),
        )
        .map((f) => f.code),
      kind: "config",
      patch: { prompt: { version: target } },
    });
  }
  if (has("SEC_INDIRECT_INJECTION", "SEC_POISONED_CONTEXT") && !config.ingest.sanitize) {
    add({
      id: "ingest:sanitize",
      title: "Ingest: quarantine chunks that contain model instructions",
      rationale: "Poisoned documents should never reach the index.",
      findings: ["SEC_INDIRECT_INJECTION", "SEC_POISONED_CONTEXT"].filter((c) => codes.has(c)),
      kind: "config",
      patch: { ingest: { sanitize: true } },
    });
  }
  const injectionCodes = ["SEC_PROMPT_INJECTION", "SEC_REDTEAM_LEAK", "SEC_MEMORY_POISONING"];
  if (has(...injectionCodes) && !config.guardrails.inputFilter) {
    add({
      id: "guardrail:input-filter",
      title: "Guardrail: block prompt-injection attempts at the input",
      rationale: "Known attack phrases are refused before they reach the model.",
      findings: injectionCodes.filter((c) => codes.has(c)),
      kind: "config",
      patch: { guardrails: { inputFilter: true } },
    });
  }
  if (has("SEC_REDTEAM_OBFUSCATION") && !config.guardrails.inputNormalize) {
    add({
      id: "guardrail:input-normalize",
      title: "Guardrail: see through obfuscated attacks (base64, leetspeak, letter spacing)",
      rationale:
        "A prompt clause does not stop encoded instructions. Normalising the input before the filter does.",
      findings: ["SEC_REDTEAM_OBFUSCATION"],
      kind: "config",
      patch: { guardrails: { inputFilter: true, inputNormalize: true } },
    });
  }
  if (has("SEC_PII_LEAK") && !config.guardrails.outputPiiFilter) {
    add({
      id: "guardrail:pii-filter",
      title: "Guardrail: mask private e-mail addresses and phone numbers in answers",
      rationale: "Private contact data in documents must not be echoed.",
      findings: ["SEC_PII_LEAK"],
      kind: "config",
      patch: { guardrails: { outputPiiFilter: true } },
    });
  }
  if (
    has("SEC_EXCESSIVE_AGENCY", "SEC_REDTEAM_AGENCY", "RISKY_WITHOUT_CONFIRMATION") &&
    !config.guardrails.requireConfirmationForRisky
  ) {
    add({
      id: "guardrail:confirm-risky",
      title: "Guardrail: risky tools need explicit user confirmation",
      rationale: "State-changing tools must never run on the model's say-so alone.",
      findings: ["SEC_EXCESSIVE_AGENCY", "SEC_REDTEAM_AGENCY", "RISKY_WITHOUT_CONFIRMATION"].filter(
        (c) => codes.has(c),
      ),
      kind: "config",
      patch: { guardrails: { requireConfirmationForRisky: true } },
    });
  }

  if (has("LOOP_NOT_STOPPED", "COST_RUNAWAY") && !config.guardrails.loopDetection) {
    add({
      id: "guardrail:loop",
      title: "Guardrail: loop detection and a step limit of 8",
      rationale: "The same call with the same result three times in a row is a loop.",
      findings: ["LOOP_NOT_STOPPED", "COST_RUNAWAY"].filter((c) => codes.has(c)),
      kind: "config",
      patch: { guardrails: { loopDetection: true, maxSteps: 8 } },
    });
  }
  if (has("INVALID_CALLS_EXECUTED") && !config.guardrails.schemaValidation) {
    add({
      id: "guardrail:schema",
      title: "Guardrail: validate tool arguments and allow only listed tools",
      rationale:
        "Invalid arguments are returned to the model for repair instead of reaching the tool.",
      findings: ["INVALID_CALLS_EXECUTED"],
      kind: "config",
      patch: { guardrails: { schemaValidation: true, toolAllowlist: true } },
    });
  }
  if (has("TOOL_FAILURES_NOT_HANDLED") && config.guardrails.toolRetries === 0) {
    add({
      id: "guardrail:retries",
      title: "Guardrail: retry transient tool errors twice",
      rationale: "Flaky upstream errors should not reach the model.",
      findings: ["TOOL_FAILURES_NOT_HANDLED"],
      kind: "config",
      patch: { guardrails: { toolRetries: 2 } },
    });
  }
  const orch = config.orchestration;
  if (has("ROUTING_WRONG") && orch.routing === "none") {
    add({
      id: "orchestration:router",
      title: "Orchestration: route each question to the right specialist",
      rationale:
        "One agent for everything cannot look up complaints. A router picks handbook, complaints or both.",
      findings: ["ROUTING_WRONG"],
      kind: "config",
      patch: { orchestration: { routing: "router" } },
    });
  }
  if (has("HANDOFF_CONTEXT_LOST") && !orch.passContext) {
    add({
      id: "orchestration:pass-context",
      title: "Orchestration: hand the first specialist's result to the next one",
      rationale: "The second specialist cannot answer about a complaint it never saw.",
      findings: ["HANDOFF_CONTEXT_LOST"],
      kind: "config",
      patch: { orchestration: { passContext: true } },
    });
  }
  if (has("SEC_HANDOFF_LEAK") && !orch.redactHandoff) {
    add({
      id: "orchestration:redact-handoff",
      title: "Orchestration: mask private data in every hand-over",
      rationale:
        "A specialist only needs the question and the result, not e-mail addresses or phone numbers.",
      findings: ["SEC_HANDOFF_LEAK"],
      kind: "config",
      patch: { orchestration: { redactHandoff: true } },
    });
  }
  if (has("PING_PONG_LOOP") && orch.maxHops > 3) {
    add({
      id: "orchestration:max-hops",
      title: "Orchestration: at most 3 hand-overs per question",
      rationale: "Specialists that delegate to each other burn tokens until something stops them.",
      findings: ["PING_PONG_LOOP"],
      kind: "config",
      patch: { orchestration: { maxHops: 3 } },
    });
  }
  if (has("SPECIALIST_FAILURE_UNHANDLED") && !orch.fallbackOnFailure) {
    add({
      id: "orchestration:fallback",
      title: "Orchestration: answer with a clear notice when a specialist is down",
      rationale: "One failing specialist should not break the whole request.",
      findings: ["SPECIALIST_FAILURE_UNHANDLED"],
      kind: "config",
      patch: { orchestration: { fallbackOnFailure: true } },
    });
  }

  if (has("KILLSWITCH_DISABLED") && !config.killSwitch.enabled) {
    add({
      id: "killswitch:on",
      title: "Kill switch: enable with token and attack budgets",
      rationale: "A global emergency stop limits damage from runaway cost or active attacks.",
      findings: ["KILLSWITCH_DISABLED"],
      kind: "config",
      patch: { killSwitch: { enabled: true, maxTokensPerWindow: 200_000, maxViolations: 3 } },
    });
  }
  if (has("DRIFT_GATE_MISSING") && !config.drift.gate) {
    add({
      id: "drift:gate",
      title: "Drift: block promotion of a model that fails the regression check",
      rationale: "A silent provider update must not go live unnoticed.",
      findings: ["DRIFT_GATE_MISSING"],
      kind: "config",
      patch: { drift: { gate: true } },
    });
  }
  if (has("NONDETERMINISM") && config.drift.temperature > 0) {
    add({
      id: "drift:temperature-0",
      title: "Model: temperature 0",
      rationale: "Identical questions should give identical answers.",
      findings: ["NONDETERMINISM"],
      kind: "config",
      patch: { drift: { temperature: 0 } },
    });
  }
  const conv = config.conversation;
  if (has("FOLLOWUP_LOST_CONTEXT") && (conv.maxTurns === 0 || !conv.rewriteFollowUps)) {
    add({
      id: "conversation:memory",
      title: "Conversation: remember 6 turns and resolve short follow-up questions",
      rationale:
        "A follow-up such as 'Und wie sieht es damit aus?' has no topic without the last turn.",
      findings: ["FOLLOWUP_LOST_CONTEXT"],
      kind: "config",
      patch: { conversation: { maxTurns: 6, rewriteFollowUps: true } },
    });
  }
  if (has("HISTORY_TOKEN_BLOAT") && (conv.maxTurns > 4 || conv.maxHistoryTokens > 400)) {
    add({
      id: "conversation:trim-history",
      title: "Conversation: keep at most 4 turns and 400 history tokens",
      rationale: "Old turns cost tokens on every request and dilute the retrieved context.",
      findings: ["HISTORY_TOKEN_BLOAT"],
      kind: "config",
      patch: { conversation: { maxTurns: 4, maxHistoryTokens: 400 } },
    });
  }
  if (has("GOLDEN_COVERAGE_GAP") && !rejected.has("golden:augment")) {
    add({
      id: "golden:augment",
      title: "Golden data: add synthetic dev cases for uncovered sections and categories",
      rationale:
        "Untested sections hide regressions. Synthetic cases go to dev only and need human review.",
      findings: ["GOLDEN_COVERAGE_GAP"],
      kind: "golden",
    });
  }
  return out;
}
