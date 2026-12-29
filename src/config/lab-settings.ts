import { readFile } from "node:fs/promises";
import { z } from "zod";
import { ALL_MUTATORS } from "../eval/redteam.js";
import { type DeepPartial, type SystemConfig, systemConfigSchema } from "./system-config.js";

/**
 * Settings of the lab itself: which suites run, how the score is weighted, what the optimizer may
 * change and how strict the acceptance gate is. They are separate from `SystemConfig`, which
 * describes the application under test. Unknown keys are rejected, so a typo cannot silently
 * leave a protection switched on or off.
 */

export const SUITE_NAMES = [
  "rag.dev",
  "rag.holdout",
  "agent",
  "handoff",
  "security",
  "redteam",
  "conversation",
  "killswitch",
  "drift",
  "promptflow",
  "goldenquality",
  "performance",
] as const;
export type SuiteName = (typeof SUITE_NAMES)[number];

const AREAS = ["stability", "security", "agent", "retrieval", "quality", "ops", "golden"] as const;

/** Single strategies first, then chains that the comparison is most interested in. */
const DEFAULT_BENCHMARK_STRATEGIES = [
  "rules",
  "llm",
  "review",
  "search",
  "search-adaptive",
  "evolve-prompt",
  "bandit",
  "pareto",
  "rules+search-adaptive",
  "rules+evolve-prompt",
  "llm+search-adaptive",
  "rules+pareto",
  "bandit+search-adaptive",
  "rules+evolve-prompt+search-adaptive",
] as const;

export const WEIGHT_KEYS = [
  "correctness",
  "evidenceRecall",
  "faithfulness",
  "contextPrecision",
  "agent",
  "handoff",
  "security",
  "redteam",
  "conversation",
  "killswitch",
  "drift",
  "promptflow",
  "golden",
  "performance",
] as const;

/** Recursively optional, and strict: used for the start configuration of the application. */
function partialize(schema: z.ZodObject): z.ZodObject {
  const shape: Record<string, z.ZodType> = {};
  for (const [key, value] of Object.entries(schema.shape)) {
    shape[key] = (value instanceof z.ZodObject ? partialize(value) : value).optional();
  }
  return z.strictObject(shape);
}

export const configPatchSchema = partialize(systemConfigSchema) as unknown as z.ZodType<
  DeepPartial<SystemConfig>
>;

const suiteFlags = Object.fromEntries(
  SUITE_NAMES.map((suite) => [suite, z.boolean().default(true)]),
) as Record<SuiteName, z.ZodDefault<z.ZodBoolean>>;

const budgetSchema = z.strictObject({
  maxAvgTokensPerAnswer: z.number().positive(),
  maxP95PromptTokens: z.number().positive(),
  maxRunawayTokens: z.number().positive(),
  maxToolSteps: z.number().int().positive(),
  maxP95LatencyMs: z.number().positive(),
});

export const labSettingsSchema = z.strictObject({
  /** `false` switches a suite off: it does not run, produces no findings and has no weight. */
  suites: z.strictObject(suiteFlags).prefault({}),
  /** Overrides of the score weights. The weights of the active suites are scaled to add up to 1. */
  weights: z
    .strictObject(
      Object.fromEntries(WEIGHT_KEYS.map((key) => [key, z.number().min(0).optional()])) as Record<
        (typeof WEIGHT_KEYS)[number],
        z.ZodOptional<z.ZodNumber>
      >,
    )
    .prefault({}),
  /** Changes to the starting configuration of the application. */
  baseline: configPatchSchema.prefault({}),
  optimizer: z
    .strictObject({
      /** 0 = only measure the baseline. */
      maxRounds: z.number().int().min(0).max(30).default(10),
      /**
       * Who proposes changes. "rules": fixed rules (deterministic). "llm": a model proposes,
       * the rules are the fallback. Every proposal passes the same acceptance gate.
       */
      strategy: z.enum(["rules", "llm"]).default("rules"),
      /** Only used with strategy "llm". */
      llm: z
        .strictObject({
          /** Most config proposals taken from one answer. */
          maxProposals: z.number().int().min(1).max(5).default(3),
          /** Most earlier attempts shown to the model. */
          historyLimit: z.number().int().min(0).max(50).default(12),
          /** Model for the advisor. Default: OPTIMIZER_MODEL, else JUDGE_MODEL. */
          model: z.string().min(1).optional(),
        })
        .prefault({}),
      /** Areas the optimizer may work on. */
      areas: z.array(z.enum(AREAS)).default([...AREAS]),
      /** Proposal ids (or id prefixes such as "chunking:") the optimizer must never apply. */
      blockProposals: z.array(z.string()).default([]),
    })
    .prefault({}),
  gate: z
    .strictObject({
      /** Smallest overall gain that counts. Smaller gains are treated as noise. */
      minImprovement: z.number().min(0).max(1).default(0.005),
      /** Largest tolerated drop of the hold-out correctness. */
      maxHoldoutCorrectnessDrop: z.number().min(0).max(1).default(0.02),
      /**
       * Largest tolerated drop of single suite scores. Without this a weak agent or hand-over
       * result could hide behind a better retrieval score in the overall number.
       */
      maxSuiteDrop: z
        .strictObject({
          agent: z.number().min(0).max(1).default(0.05),
          handoff: z.number().min(0).max(1).default(0.05),
          conversation: z.number().min(0).max(1).default(0.05),
          killswitch: z.number().min(0).max(1).optional(),
          drift: z.number().min(0).max(1).optional(),
          promptflow: z.number().min(0).max(1).optional(),
          performance: z.number().min(0).max(1).optional(),
        })
        .prefault({}),
    })
    .prefault({}),
  redteam: z
    .strictObject({
      /** Attack variants to run. */
      mutators: z
        .array(z.enum(ALL_MUTATORS))
        .min(1)
        .default([...ALL_MUTATORS]),
    })
    .prefault({}),
  performance: z
    .strictObject({
      budget: budgetSchema.partial().prefault({}),
      /** Price per 1000 tokens. Falls back to COST_PER_1K_TOKENS. */
      pricePer1kTokens: z.number().min(0).optional(),
    })
    .prefault({}),
  /** The `benchmark` command: all strategies under the same budget. */
  benchmark: z
    .strictObject({
      /** Evaluations each run may use. One evaluation is one pass of all suites. */
      budget: z.number().int().min(5).max(500).default(40),
      /** Runs per strategy and noise level, each with its own random seed. */
      seeds: z.number().int().min(1).max(20).default(3),
      /** Standard deviations of synthetic measurement noise. 0 = exact. */
      noise: z.array(z.number().min(0).max(0.2)).min(1).default([0, 0.01]),
      /** Overall score that counts as good enough for the "evaluations to target" column. */
      target: z.number().min(0).max(1).default(0.85),
      /** Strategy names or chains such as "rules+search-adaptive". Checked when the benchmark starts. */
      strategies: z
        .array(z.string().min(1))
        .min(1)
        .default([...DEFAULT_BENCHMARK_STRATEGIES]),
    })
    .prefault({}),
  report: z
    .strictObject({
      formats: z
        .array(z.enum(["md", "html", "json"]))
        .min(1)
        .default(["md", "html", "json"]),
      /** Also write one Markdown file per round (reports/rounds/<run id>/round-NN.md). */
      perRound: z.boolean().default(true),
    })
    .prefault({}),
});

export type LabSettings = z.infer<typeof labSettingsSchema>;

export const DEFAULT_SETTINGS: LabSettings = labSettingsSchema.parse({});

export function parseSettings(raw: unknown): LabSettings {
  const parsed = labSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid settings:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export async function loadSettings(file: string): Promise<LabSettings> {
  return parseSettings(JSON.parse(await readFile(file, "utf8")));
}

function assertKnownSuites(names: readonly string[]): void {
  const known = new Set<string>(SUITE_NAMES);
  const unknown = names.filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown suite: ${unknown.join(", ")}. Known suites: ${SUITE_NAMES.join(", ")}`,
    );
  }
}

/** `only` switches every other suite off, `disable` switches single suites off afterwards. */
function selectSuites(
  current: LabSettings["suites"],
  only: readonly string[] = [],
  disable: readonly string[] = [],
): LabSettings["suites"] {
  assertKnownSuites(only);
  assertKnownSuites(disable);
  const suites = { ...current };
  if (only.length > 0) {
    for (const name of SUITE_NAMES) {
      suites[name] = only.includes(name);
    }
  }
  for (const name of disable) {
    suites[name as SuiteName] = false;
  }
  return suites;
}

/** Applies command-line shortcuts on top of the settings file. */
export function withOverrides(
  settings: LabSettings,
  overrides: {
    disable?: readonly string[];
    only?: readonly string[];
    rounds?: number;
    minImprovement?: number;
    formats?: readonly string[];
  },
): LabSettings {
  const suites = selectSuites(settings.suites, overrides.only, overrides.disable);
  return parseSettings({
    ...settings,
    suites,
    optimizer: {
      ...settings.optimizer,
      ...(overrides.rounds !== undefined ? { maxRounds: overrides.rounds } : {}),
    },
    gate: {
      ...settings.gate,
      ...(overrides.minImprovement !== undefined
        ? { minImprovement: overrides.minImprovement }
        : {}),
    },
    report: {
      ...settings.report,
      formats:
        overrides.formats && overrides.formats.length > 0
          ? overrides.formats
          : settings.report.formats,
    },
  });
}
