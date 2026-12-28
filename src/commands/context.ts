import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Env } from "../config/env.js";
import {
  DEFAULT_SETTINGS,
  type LabSettings,
  loadSettings,
  withOverrides,
} from "../config/lab-settings.js";
import { BASELINE_CONFIG, type SystemConfig, systemConfigSchema } from "../config/system-config.js";
import { loadTestData } from "../eval/golden.js";
import type { Backends } from "../eval/system.js";
import type { Tracer } from "../obs/tracer.js";
import { loadDocs, loadEdges } from "../rag/docs.js";
import type { EvalContext } from "../sim/evaluate.js";

export const DATA_DIR = resolve(process.env.DATA_DIR ?? "data");
export const REPORT_DIR = resolve(process.env.REPORT_DIR ?? "reports");
export const ACTIVE_CONFIG = `${REPORT_DIR}/final-config.json`;

/** The command-line options, as `parseArgs` returns them. */
export interface CliValues {
  offline?: boolean | undefined;
  rounds?: string | undefined;
  settings?: string | undefined;
  "disable-suite"?: string | undefined;
  "only-suite"?: string | undefined;
  "min-improvement"?: string | undefined;
  format?: string | undefined;
  strategy?: string | undefined;
  strategies?: string | undefined;
  budget?: string | undefined;
  seeds?: string | undefined;
  seed?: string | undefined;
  noise?: string | undefined;
  target?: string | undefined;
  file?: string | undefined;
  "push-url"?: string | undefined;
  limit?: string | undefined;
}

/** What every command gets. */
export interface CommandContext {
  values: CliValues;
  env: Env;
  backends: Backends;
  tracer: Tracer;
}

export async function loadCorpus() {
  return {
    docs: await loadDocs(`${DATA_DIR}/docs`),
    edges: await loadEdges(`${DATA_DIR}/graph/edges.json`),
  };
}

/** `CONFIG_FILE=baseline` asks for the weak baseline on purpose. */
const BASELINE_KEYWORD = "baseline";

/**
 * A broken config must never turn the guardrails off silently, so only one case falls back to the
 * baseline: nothing was requested and no simulation has written a config yet.
 */
export async function loadActiveConfig(): Promise<SystemConfig> {
  const requested = process.env.CONFIG_FILE;
  if (requested === BASELINE_KEYWORD) {
    return BASELINE_CONFIG;
  }
  const file = requested ?? ACTIVE_CONFIG;
  try {
    return systemConfigSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    const isMissing = (error as NodeJS.ErrnoException).code === "ENOENT";
    if (requested || !isMissing) {
      throw new Error(`Cannot load the config from ${file}`, { cause: error });
    }
    console.warn(
      `No config at ${file}; using the baseline config without guardrails. Run 'simulate' to produce an improved one.`,
    );
    return BASELINE_CONFIG;
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(REPORT_DIR, { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Splits "a, b,c" into its parts. */
export function splitList(value: string | undefined): string[] {
  if (!value) {
    return [];
  }
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

export function requireNumber(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`--${name} must be a number, got '${value}'`);
  }
  return parsed;
}

export function optionalNumber(value: string | undefined, name: string): number | undefined {
  return value === undefined ? undefined : requireNumber(value, name);
}

/** Settings file (--settings, LAB_SETTINGS or ./lab.settings.json) plus command-line shortcuts. */
export async function resolveSettings(values: CliValues): Promise<LabSettings> {
  const explicit = values.settings ?? process.env.LAB_SETTINGS;
  const file = explicit ?? resolve("lab.settings.json");
  let base: LabSettings = DEFAULT_SETTINGS;
  try {
    base = await loadSettings(file);
  } catch (err) {
    // A missing default file means "defaults". A file that was asked for must exist and be valid.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" || explicit) {
      throw err;
    }
  }
  const rounds = optionalNumber(values.rounds, "rounds");
  const minImprovement = optionalNumber(values["min-improvement"], "min-improvement");
  return withOverrides(base, {
    disable: splitList(values["disable-suite"]),
    only: splitList(values["only-suite"]),
    formats: splitList(values.format),
    ...(rounds !== undefined ? { rounds } : {}),
    ...(minImprovement !== undefined ? { minImprovement } : {}),
  });
}

/** Collects everything an evaluation needs. */
export async function createEvalContext(
  { env, backends, tracer }: CommandContext,
  settings: LabSettings,
): Promise<EvalContext> {
  return {
    backends,
    corpus: await loadCorpus(),
    data: await loadTestData(`${DATA_DIR}/golden`),
    tracer,
    deepEvalUrl: env.DEEPEVAL_URL,
    settings,
    perf: {
      budget: settings.performance.budget,
      pricePer1kTokens: settings.performance.pricePer1kTokens ?? env.COST_PER_1K_TOKENS,
    },
  };
}
