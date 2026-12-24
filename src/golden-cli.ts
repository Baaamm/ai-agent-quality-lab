import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import type { Env } from "./config/env.js";
import { goldenCaseSchema } from "./eval/golden.js";
import { applyReview, candidateFileSchema } from "./eval/review.js";
import { candidatesFromTraces, fetchTraceRecords, traceRecordSchema } from "./eval/traces.js";
import { loadDocs } from "./rag/docs.js";

export interface GoldenCommandOptions {
  dataDir: string;
  reportDir: string;
  env: Env;
  file: string | undefined;
  limit: number;
}

const readJson = async <T>(file: string, schema: z.ZodType<T>): Promise<T> =>
  schema.parse(JSON.parse(await readFile(file, "utf8")));

const writeJson = async (file: string, value: unknown): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
};

export const GOLDEN_COMMANDS = ["golden-from-traces", "golden-apply"] as const;

/** Returns the process exit code. */
export async function runGoldenCommand(
  command: (typeof GOLDEN_COMMANDS)[number],
  options: GoldenCommandOptions,
): Promise<number> {
  const goldenFile = `${options.dataDir}/golden/golden.json`;
  const golden = await readJson(goldenFile, z.array(goldenCaseSchema));

  if (command === "golden-from-traces") {
    const records = options.file
      ? await readJson(options.file, z.array(traceRecordSchema))
      : await fetchTraceRecords(options.env, options.limit);
    const candidates = candidatesFromTraces(records, golden);
    const out = `${options.reportDir}/golden-candidates-traces.json`;
    await writeJson(out, candidates);
    console.log(
      `${records.length} traces read, ${candidates.length} candidates written to ${out}.\n` +
        "Next: write expectedAnswer and expectedDocs, set decision to approve or reject, then run 'golden-apply --file <that file>'.",
    );
    return 0;
  }

  const file = options.file ?? `${options.reportDir}/golden-candidates.json`;
  const candidates = await readJson(file, candidateFileSchema);
  const docs = await loadDocs(`${options.dataDir}/docs`);
  const outcome = applyReview(golden, candidates, new Set(docs.map((doc) => doc.id)));

  const rejectedFile = `${options.dataDir}/golden/rejected.json`;
  const previouslyRejected = await readJson(rejectedFile, z.array(z.string())).catch(
    (): string[] => [],
  );
  if (outcome.approved.length > 0) {
    await writeJson(goldenFile, outcome.golden);
  }
  if (outcome.rejectedQuestions.length > 0) {
    await writeJson(rejectedFile, [
      ...new Set([...previouslyRejected, ...outcome.rejectedQuestions]),
    ]);
  }
  await writeJson(file, outcome.pending);

  console.log(
    `Approved ${outcome.approved.length}, rejected ${outcome.rejectedQuestions.length}, ` +
      `still pending ${outcome.pending.length}.`,
  );
  for (const error of outcome.errors) {
    console.error(`Not applied: ${error}`);
  }
  return outcome.errors.length > 0 ? 1 : 0;
}
