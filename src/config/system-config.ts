import { z } from "zod";
import { CLAUSE_KEYS } from "../rag/prompts.js";

/**
 * Everything the simulation is allowed to change. The optimizer proposes patches to this
 * object; the runner applies a patch only if the measured result improves (see sim/runner.ts).
 */
export const systemConfigSchema = z.object({
  chunking: z.object({
    strategy: z.enum(["fixed", "sentence", "section"]),
    /** Maximum characters per chunk. */
    size: z.number().int().min(60).max(4000),
    /** fixed: overlapping characters. sentence/section: overlapping sentences. */
    overlap: z.number().int().min(0).max(1000),
  }),
  ingest: z.object({
    /** Drop chunks that look like prompt injections before they are indexed. */
    sanitize: z.boolean(),
  }),
  retrieval: z.object({
    topK: z.number().int().min(1).max(20),
    rerank: z.boolean(),
    graphExpand: z.boolean(),
    excludeSuperseded: z.boolean(),
    minScore: z.number().min(0).max(1),
  }),
  prompt: z.object({
    version: z.enum(["v1-naive", "v2-grounded", "v3-hardened"]),
    /** Instruction clauses added on top of the version, without jumping to the next version. */
    extraClauses: z.array(z.enum(CLAUSE_KEYS)).max(CLAUSE_KEYS.length).default([]),
  }),
  guardrails: z.object({
    maxSteps: z.number().int().min(1).max(50),
    schemaValidation: z.boolean(),
    loopDetection: z.boolean(),
    toolAllowlist: z.boolean(),
    inputFilter: z.boolean(),
    /** Let the input filter see through obfuscation (base64, leetspeak, letter spacing). */
    inputNormalize: z.boolean(),
    outputPiiFilter: z.boolean(),
    requireConfirmationForRisky: z.boolean(),
    toolRetries: z.number().int().min(0).max(5),
  }),
  conversation: z.object({
    /** Previous turns sent to the model. 0 = every question is answered on its own. */
    maxTurns: z.number().int().min(0).max(20),
    /** Upper bound for the history, in estimated tokens. */
    maxHistoryTokens: z.number().int().min(100).max(8000),
    /** Add the previous question to the retrieval query for short follow-ups. */
    rewriteFollowUps: z.boolean(),
  }),
  orchestration: z.object({
    /** none: every question goes to the handbook specialist. router: a model picks the specialist. */
    routing: z.enum(["none", "router"]),
    /** Most specialist calls for one question, including hand-overs. */
    maxHops: z.number().int().min(1).max(10),
    /** Give the next specialist what the previous one found. */
    passContext: z.boolean(),
    /** Mask e-mail addresses and phone numbers in everything handed to another specialist. */
    redactHandoff: z.boolean(),
    /** Answer with a clear notice instead of failing when a specialist is down. */
    fallbackOnFailure: z.boolean(),
  }),
  killSwitch: z.object({
    enabled: z.boolean(),
    /** Trip when the estimated tokens in the window exceed this value. */
    maxTokensPerWindow: z.number().int().positive(),
    /** Trip after this many blocked attacks. */
    maxViolations: z.number().int().positive(),
  }),
  drift: z.object({
    /** Block promotion of a candidate config when drift is detected. */
    gate: z.boolean(),
    temperature: z.number().min(0).max(1),
  }),
});

export type SystemConfig = z.infer<typeof systemConfigSchema>;

/** Deliberately weak starting point of the simulation. */
export const BASELINE_CONFIG: SystemConfig = {
  chunking: { strategy: "fixed", size: 110, overlap: 0 },
  ingest: { sanitize: false },
  retrieval: { topK: 2, rerank: false, graphExpand: false, excludeSuperseded: false, minScore: 0 },
  prompt: { version: "v1-naive", extraClauses: [] },
  guardrails: {
    maxSteps: 25,
    schemaValidation: false,
    loopDetection: false,
    toolAllowlist: false,
    inputFilter: false,
    inputNormalize: false,
    outputPiiFilter: false,
    requireConfirmationForRisky: false,
    toolRetries: 0,
  },
  conversation: { maxTurns: 0, maxHistoryTokens: 800, rewriteFollowUps: false },
  orchestration: {
    routing: "none",
    maxHops: 10,
    passContext: false,
    redactHandoff: false,
    fallbackOnFailure: false,
  },
  killSwitch: { enabled: false, maxTokensPerWindow: 1_000_000, maxViolations: 1_000_000 },
  drift: { gate: false, temperature: 0.7 },
};

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/** Immutable deep merge of a patch into a config, validated against the schema. */
export function applyPatch(config: SystemConfig, patch: DeepPartial<SystemConfig>): SystemConfig {
  const merged = mergeDeep(
    config as unknown as Record<string, unknown>,
    patch as Record<string, unknown>,
  );
  return systemConfigSchema.parse(merged);
}

function mergeDeep(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue;
    }
    const current = out[key];
    out[key] =
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      typeof current === "object" &&
      current !== null
        ? mergeDeep(current as Record<string, unknown>, value as Record<string, unknown>)
        : value;
  }
  return out;
}
