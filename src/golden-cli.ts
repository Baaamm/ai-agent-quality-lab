import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import type { Env } from "./config/env.js";
import { type GoldenCase, goldenCaseSchema } from "./eval/golden.js";
import { applyReview, candidateFileSchema } from "./eval/review.js";
import { candidatesFromTraces, fetchTraceRecords, traceRecordSchema } from "./eval/traces.js";
import { loadDocs } from "./rag/docs.js";
import { isMissingFile } from "./util/missing-file.js";

export interface GoldenCommandOptions {
  dataDir: string;
  reportDir: string;
  env: Env;
  file: string | undefined;
  limit: number;
}

const readJson = async <T>(file: string, schema: z.ZodType<T>): Promise<T> =>
  schema.parse(JSON.parse(await readFile(file, "utf8")));

/** A missing file is an empty list. A broken file stops the command, so it is never overwritten. */
async function readRejectedQuestions(file: string): Promise<string[]> {
  try {
    return await readJson(file, z.array(z.string()));
  } catch (error) {
    if (isMissingFile(error)) {
      return [];
    }
    throw error;
  }
}

const writeJson = async (file: string, value: unknown): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
};

export const GOLDEN_COMMANDS = ["golden-from-traces", "golden-apply"] as const;

const goldenFileOf = (dataDir: string): string => `${dataDir}/golden/golden.json`;

/** Turns production traces into candidates that a person has to review. */
async function goldenFromTraces(
  options: GoldenCommandOptions,
  golden: GoldenCase[],
): Promise<number> {
  const records = options.file
    ? await readJson(options.file, z.array(traceRecordSchema))
    : await fetchTraceRecords(options.env, options.limit);
  const candidates = candidatesFromTraces(records, golden);
  const candidatesFile = `${options.reportDir}/golden-candidates-traces.json`;
  await writeJson(candidatesFile, candidates);
  console.log(
    `${records.length} traces read, ${candidates.length} candidates written to ${candidatesFile}.\n` +
      "Next: write expectedAnswer and expectedDocs, set decision to approve or reject, then run 'golden-apply --file <that file>'.",
  );
  return 0;
}

/** Moves the approved candidates into the golden set and remembers the rejected questions. */
async function goldenApply(options: GoldenCommandOptions, golden: GoldenCase[]): Promise<number> {
  const candidatesFile = options.file ?? `${options.reportDir}/golden-candidates.json`;
  const candidates = await readJson(candidatesFile, candidateFileSchema);
  const docs = await loadDocs(`${options.dataDir}/docs`);
  const outcome = applyReview(golden, candidates, new Set(docs.map((doc) => doc.id)));

  const rejectedFile = `${options.dataDir}/golden/rejected.json`;
  const previouslyRejected = await readRejectedQuestions(rejectedFile);
  if (outcome.approved.length > 0) {
    await writeJson(goldenFileOf(options.dataDir), outcome.golden);
  }
  if (outcome.rejectedQuestions.length > 0) {
    const allRejected = new Set([...previouslyRejected, ...outcome.rejectedQuestions]);
    await writeJson(rejectedFile, [...allRejected]);
  }
  await writeJson(candidatesFile, outcome.pending);

  console.log(
    `Approved ${outcome.approved.length}, rejected ${outcome.rejectedQuestions.length}, ` +
      `still pending ${outcome.pending.length}.`,
  );
  for (const error of outcome.errors) {
    console.error(`Not applied: ${error}`);
  }
  return outcome.errors.length > 0 ? 1 : 0;
}

/** Returns the process exit code. */
export async function runGoldenCommand(
  command: (typeof GOLDEN_COMMANDS)[number],
  options: GoldenCommandOptions,
): Promise<number> {
  const golden = await readJson(goldenFileOf(options.dataDir), z.array(goldenCaseSchema));
  return command === "golden-from-traces"
    ? goldenFromTraces(options, golden)
    : goldenApply(options, golden);
}
