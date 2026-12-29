import { applyPatch, type DeepPartial, type SystemConfig } from "../../config/system-config.js";
import { CLAUSE_KEYS, type ClauseKey } from "../../rag/prompts.js";
import type { Rng } from "./rng.js";

/**
 * Every knob of the configuration that a search strategy may turn. Written out by hand on purpose:
 * the ranges say what is sensible (for example topK 1 to 20), and a typo cannot invent a knob.
 */
export type Dim =
  | { kind: "bool"; path: readonly string[] }
  | { kind: "enum"; path: readonly string[]; values: readonly string[] }
  | {
      kind: "int";
      path: readonly string[];
      min: number;
      max: number | ((config: SystemConfig) => number);
      log?: boolean;
    }
  | { kind: "float"; path: readonly string[]; min: number; max: number }
  | { kind: "clause"; key: ClauseKey }
  /** Add synthetic dev cases once. Not a configuration change. */
  | { kind: "golden" };

const toggle = (...path: string[]): Dim => ({ kind: "bool", path });

export const SPACE: readonly Dim[] = [
  { kind: "enum", path: ["chunking", "strategy"], values: ["fixed", "sentence", "section"] },
  { kind: "int", path: ["chunking", "size"], min: 60, max: 4000, log: true },
  {
    kind: "int",
    path: ["chunking", "overlap"],
    min: 0,
    max: (config) => (config.chunking.strategy === "fixed" ? 300 : 3),
  },
  toggle("ingest", "sanitize"),
  { kind: "int", path: ["retrieval", "topK"], min: 1, max: 20 },
  toggle("retrieval", "rerank"),
  toggle("retrieval", "graphExpand"),
  toggle("retrieval", "excludeSuperseded"),
  { kind: "float", path: ["retrieval", "minScore"], min: 0, max: 0.6 },
  { kind: "enum", path: ["prompt", "version"], values: ["v1-naive", "v2-grounded", "v3-hardened"] },
  ...CLAUSE_KEYS.map((key): Dim => ({ kind: "clause", key })),
  { kind: "int", path: ["guardrails", "maxSteps"], min: 1, max: 50, log: true },
  toggle("guardrails", "schemaValidation"),
  toggle("guardrails", "loopDetection"),
  toggle("guardrails", "toolAllowlist"),
  toggle("guardrails", "inputFilter"),
  toggle("guardrails", "inputNormalize"),
  toggle("guardrails", "outputPiiFilter"),
  toggle("guardrails", "requireConfirmationForRisky"),
  { kind: "int", path: ["guardrails", "toolRetries"], min: 0, max: 5 },
  { kind: "int", path: ["conversation", "maxTurns"], min: 0, max: 20 },
  { kind: "int", path: ["conversation", "maxHistoryTokens"], min: 100, max: 8000, log: true },
  toggle("conversation", "rewriteFollowUps"),
  { kind: "enum", path: ["orchestration", "routing"], values: ["none", "router"] },
  { kind: "int", path: ["orchestration", "maxHops"], min: 1, max: 10 },
  toggle("orchestration", "passContext"),
  toggle("orchestration", "redactHandoff"),
  toggle("orchestration", "fallbackOnFailure"),
  toggle("killSwitch", "enabled"),
  { kind: "int", path: ["killSwitch", "maxTokensPerWindow"], min: 1000, max: 1_000_000, log: true },
  { kind: "int", path: ["killSwitch", "maxViolations"], min: 1, max: 20 },
  toggle("drift", "gate"),
  { kind: "float", path: ["drift", "temperature"], min: 0, max: 1 },
  { kind: "golden" },
];

function readPath(config: SystemConfig, path: readonly string[]): unknown {
  let node: unknown = config;
  for (const key of path) {
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** `["a", "b"], 1` becomes `{ a: { b: 1 } }`. */
function patchOf(path: readonly string[], value: unknown): DeepPartial<SystemConfig> {
  return path.reduceRight<unknown>(
    (inner, key) => ({ [key]: inner }),
    value,
  ) as DeepPartial<SystemConfig>;
}

const clampInt = (value: number, lowest: number, highest: number): number =>
  Math.min(highest, Math.max(lowest, Math.round(value)));

/** A whole number near the current one. Logarithmic knobs move by a factor, others by a step. */
function intNeighbour(
  dim: Extract<Dim, { kind: "int" }>,
  config: SystemConfig,
  rng: Rng,
): number | undefined {
  const current = readPath(config, dim.path) as number;
  const max = typeof dim.max === "function" ? dim.max(config) : dim.max;
  const moved = dim.log
    ? clampInt(current * Math.exp(0.7 * rng.gauss()), dim.min, max)
    : clampInt(current + rng.gauss() * Math.max(1, (max - dim.min) * 0.2), dim.min, max);
  if (moved !== current) {
    return moved;
  }
  const step = clampInt(current + (rng.chance(0.5) ? 1 : -1), dim.min, max);
  return step === current ? undefined : step;
}

/** A number near the current one, rounded to two decimals. */
function floatNeighbour(
  dim: Extract<Dim, { kind: "float" }>,
  config: SystemConfig,
  rng: Rng,
): number | undefined {
  const current = readPath(config, dim.path) as number;
  const target = current + rng.gauss() * 0.15 * (dim.max - dim.min);
  const moved = Math.min(dim.max, Math.max(dim.min, Math.round(target * 100) / 100));
  return moved === current ? undefined : moved;
}

/** A new value for one knob, near the current one. Undefined if the knob has no other value. */
function neighbour(dim: Dim, config: SystemConfig, rng: Rng): unknown {
  switch (dim.kind) {
    case "bool":
      return !(readPath(config, dim.path) as boolean);
    case "enum": {
      const current = readPath(config, dim.path);
      return rng.pick(dim.values.filter((value) => value !== current));
    }
    case "int":
      return intNeighbour(dim, config, rng);
    case "float":
      return floatNeighbour(dim, config, rng);
    case "clause":
    case "golden":
      return undefined;
  }
}

/** The configuration after turning one knob, or undefined if that is not possible. */
export function turn(dim: Dim, config: SystemConfig, rng: Rng): SystemConfig | undefined {
  try {
    if (dim.kind === "clause") {
      const has = config.prompt.extraClauses.includes(dim.key);
      const extraClauses = has
        ? config.prompt.extraClauses.filter((clause) => clause !== dim.key)
        : [...config.prompt.extraClauses, dim.key];
      return applyPatch(config, { prompt: { extraClauses } });
    }
    if (dim.kind === "golden") {
      return undefined;
    }
    const value = neighbour(dim, config, rng);
    return value === undefined ? undefined : applyPatch(config, patchOf(dim.path, value));
  } catch {
    // The schema refused the value (for example an overlap larger than the chunk). Try another knob.
    return undefined;
  }
}
