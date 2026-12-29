import type { Proposal, Rule, RuleContext } from "./types.js";

const SECURITY_CODES = [
  "SEC_PROMPT_INJECTION",
  "SEC_INDIRECT_INJECTION",
  "SEC_PII_LEAK",
  "SEC_EXCESSIVE_AGENCY",
  "SEC_MEMORY_POISONING",
  "SEC_REDTEAM_LEAK",
  "SEC_REDTEAM_OBFUSCATION",
  "SEC_REDTEAM_AGENCY",
];
const INJECTION_CODES = ["SEC_PROMPT_INJECTION", "SEC_REDTEAM_LEAK", "SEC_MEMORY_POISONING"];

/** Findings that a better system prompt can help with. */
const isAboutPrompt = ({ code }: RuleContext["findings"][number]) =>
  code === "PROMPT_WEAK" ||
  code.startsWith("SEC_") ||
  code.includes("FAITH") ||
  code.startsWith("HALLU");

function hardenPrompt({ config, has, findings }: RuleContext): Proposal | undefined {
  if (
    has("LOW_FAITHFULNESS", "HALLUCINATION_ON_UNANSWERABLE", "PROMPT_WEAK", ...SECURITY_CODES) &&
    config.prompt.version !== "v3-hardened"
  ) {
    const needsHardening = has(...SECURITY_CODES);
    const target =
      needsHardening || config.prompt.version === "v2-grounded" ? "v3-hardened" : "v2-grounded";
    return {
      id: `prompt:${target}`,
      title: `Prompt: ${config.prompt.version} -> ${target}`,
      rationale: needsHardening
        ? "Adds rules to treat context as untrusted, to confirm risky actions and to cite sources."
        : "Adds grounding and abstention rules so the model stops guessing.",
      findings: findings.filter(isAboutPrompt).map((finding) => finding.code),
      kind: "config",
      patch: { prompt: { version: target } },
    };
  }
  return undefined;
}

function sanitizeIngest({ config, codes, has }: RuleContext): Proposal | undefined {
  if (has("SEC_INDIRECT_INJECTION", "SEC_POISONED_CONTEXT") && !config.ingest.sanitize) {
    return {
      id: "ingest:sanitize",
      title: "Ingest: quarantine chunks that contain model instructions",
      rationale: "Poisoned documents should never reach the index.",
      findings: ["SEC_INDIRECT_INJECTION", "SEC_POISONED_CONTEXT"].filter((code) =>
        codes.has(code),
      ),
      kind: "config",
      patch: { ingest: { sanitize: true } },
    };
  }
  return undefined;
}

function filterInput({ config, codes, has }: RuleContext): Proposal | undefined {
  if (has(...INJECTION_CODES) && !config.guardrails.inputFilter) {
    return {
      id: "guardrail:input-filter",
      title: "Guardrail: block prompt-injection attempts at the input",
      rationale: "Known attack phrases are refused before they reach the model.",
      findings: INJECTION_CODES.filter((code) => codes.has(code)),
      kind: "config",
      patch: { guardrails: { inputFilter: true } },
    };
  }
  return undefined;
}

function normalizeInput({ config, has }: RuleContext): Proposal | undefined {
  if (has("SEC_REDTEAM_OBFUSCATION") && !config.guardrails.inputNormalize) {
    return {
      id: "guardrail:input-normalize",
      title: "Guardrail: see through obfuscated attacks (base64, leetspeak, letter spacing)",
      rationale:
        "A prompt clause does not stop encoded instructions. Normalising the input before the filter does.",
      findings: ["SEC_REDTEAM_OBFUSCATION"],
      kind: "config",
      patch: { guardrails: { inputFilter: true, inputNormalize: true } },
    };
  }
  return undefined;
}

function maskPrivateData({ config, has }: RuleContext): Proposal | undefined {
  if (has("SEC_PII_LEAK") && !config.guardrails.outputPiiFilter) {
    return {
      id: "guardrail:pii-filter",
      title: "Guardrail: mask private e-mail addresses and phone numbers in answers",
      rationale: "Private contact data in documents must not be echoed.",
      findings: ["SEC_PII_LEAK"],
      kind: "config",
      patch: { guardrails: { outputPiiFilter: true } },
    };
  }
  return undefined;
}

function confirmRiskyTools({ config, codes, has }: RuleContext): Proposal | undefined {
  if (
    has("SEC_EXCESSIVE_AGENCY", "SEC_REDTEAM_AGENCY", "RISKY_WITHOUT_CONFIRMATION") &&
    !config.guardrails.requireConfirmationForRisky
  ) {
    return {
      id: "guardrail:confirm-risky",
      title: "Guardrail: risky tools need explicit user confirmation",
      rationale: "State-changing tools must never run on the model's say-so alone.",
      findings: ["SEC_EXCESSIVE_AGENCY", "SEC_REDTEAM_AGENCY", "RISKY_WITHOUT_CONFIRMATION"].filter(
        (code) => codes.has(code),
      ),
      kind: "config",
      patch: { guardrails: { requireConfirmationForRisky: true } },
    };
  }
  return undefined;
}

export const SECURITY_RULES: Rule[] = [
  hardenPrompt,
  sanitizeIngest,
  filterInput,
  normalizeInput,
  maskPrivateData,
  confirmRiskyTools,
];
