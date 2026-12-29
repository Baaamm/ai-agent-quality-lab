import type { SystemConfig } from "../config/system-config.js";
import type { Finding } from "../eval/types.js";
import { OPERATIONS_RULES } from "./rules/operations.js";
import { ORCHESTRATION_RULES } from "./rules/orchestration.js";
import { RETRIEVAL_RULES } from "./rules/retrieval.js";
import { SECURITY_RULES } from "./rules/security.js";
import { TOOLS_RULES } from "./rules/tools.js";
import type { Proposal } from "./rules/types.js";

export type { Proposal } from "./rules/types.js";

export type Area = "stability" | "security" | "agent" | "retrieval" | "quality" | "ops" | "golden";

/**
 * Rounds work through one area at a time, in this order, so each round can be attributed.
 * Stability comes first: sampling noise makes every later measurement unreliable.
 */
export const AREA_ORDER: Area[] = [
  "stability",
  "security",
  "agent",
  "retrieval",
  "quality",
  "ops",
  "golden",
];

export function areaOf(proposal: Pick<Proposal, "id" | "findings" | "kind" | "patch">): Area {
  if (proposal.kind === "golden") {
    return "golden";
  }
  if (proposal.id === "drift:temperature-0") {
    return "stability";
  }
  if (
    proposal.findings.some(
      (code) => code.startsWith("SEC_") || code === "RISKY_WITHOUT_CONFIRMATION",
    )
  ) {
    return "security";
  }
  if (proposal.id.startsWith("llm:")) {
    return areaOfPatch(proposal.patch);
  }
  if (proposal.id.startsWith("guardrail:") || proposal.id.startsWith("orchestration:")) {
    return "agent";
  }
  if (proposal.id.startsWith("chunking:") || proposal.id.startsWith("retrieval:")) {
    return "retrieval";
  }
  if (proposal.id.startsWith("prompt:") || proposal.id.startsWith("conversation:")) {
    return "quality";
  }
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
  const areas = Object.keys(patch ?? {}).map((section) => SECTION_AREA[section] ?? "ops");
  return AREA_ORDER.find((area) => areas.includes(area)) ?? "ops";
}

/**
 * True if the block list forbids the proposal. Rule ids match by prefix. A proposal from the
 * model has no rule id, so a block entry such as "guardrail:pii" blocks every model proposal
 * that touches the guardrails section (deliberately broad: the safe side).
 */
export function isBlocked(proposal: Proposal, blockList: readonly string[]): boolean {
  if (blockList.some((blocked) => proposal.id.startsWith(blocked))) {
    return true;
  }
  if (!proposal.id.startsWith("llm:")) {
    return false;
  }
  const prefixes = Object.keys(proposal.patch ?? {}).map((section) => SECTION_PREFIX[section]);
  return blockList.some((blocked) =>
    prefixes.some((prefix) => prefix !== undefined && blocked.startsWith(prefix)),
  );
}

/** The order matters: it is the order in which proposals are applied. */
const RULES = [
  ...RETRIEVAL_RULES,
  ...SECURITY_RULES,
  ...TOOLS_RULES,
  ...ORCHESTRATION_RULES,
  ...OPERATIONS_RULES,
];

/**
 * Rule-based advisor: translates findings into concrete, reviewable changes. It is deliberately
 * not a black box. The runner decides whether a change survives (see sim/runner.ts).
 */
export function propose(
  findings: Finding[],
  config: SystemConfig,
  rejected: ReadonlySet<string>,
): Proposal[] {
  const codes = new Set(findings.map((finding) => finding.code));
  const has = (...wanted: string[]) => wanted.some((code) => codes.has(code));
  const context = { config, findings, rejected, codes, has };

  return RULES.map((rule) => rule(context)).filter(
    (proposal): proposal is Proposal => proposal !== undefined && !rejected.has(proposal.id),
  );
}
