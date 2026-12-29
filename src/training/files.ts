import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { isMissingFile } from "../util/missing-file.js";
import type { ChatExample, LabeledText } from "./types.js";
import { isTrainingLabel, TRAINING_LABELS } from "./types.js";

const labelSchema = z.enum(TRAINING_LABELS);

export const QuestionsSchema = z.array(
  z.strictObject({ text: z.string().min(1), label: labelSchema.optional() }),
);

export const ProposalsSchema = z.array(
  z.strictObject({
    text: z.string().min(1),
    votes: z.strictObject({
      seed: labelSchema.optional(),
      rules: labelSchema.optional(),
      model: labelSchema.optional(),
    }),
    label: labelSchema,
    status: z.enum(["auto", "review"]),
  }),
);

const LabeledTextsSchema = z.array(z.strictObject({ text: z.string(), label: labelSchema }));

export function readJson<T>(path: string, schema: z.ZodType<T>): T {
  return schema.parse(JSON.parse(readFileSync(path, "utf8")));
}

/**
 * The labels people set in Label Studio. No file yet means nothing was reviewed. A broken file stops
 * the command, because going on would silently drop those decisions.
 */
export function readReviewed(path: string): LabeledText[] {
  try {
    return readJson(path, LabeledTextsSchema);
  } catch (error) {
    if (isMissingFile(error)) {
      return [];
    }
    throw error;
  }
}

export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function writeJsonl(path: string, rows: readonly unknown[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
}

export function readJsonl(path: string): unknown[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as unknown);
}

/** Reads a chat file again and returns question and answer of every line. */
export function readLabeledChat(path: string): LabeledText[] {
  return readJsonl(path).map((row) => {
    const messages = (row as ChatExample).messages;
    const user = messages.find((message) => message.role === "user")?.content ?? "";
    const answer = messages.find((message) => message.role === "assistant")?.content ?? "";
    const label: unknown = (JSON.parse(answer) as { intent?: unknown }).intent;
    if (!isTrainingLabel(label)) {
      throw new Error(`${path}: unknown intent in answer ${answer}`);
    }
    return { text: user, label };
  });
}
