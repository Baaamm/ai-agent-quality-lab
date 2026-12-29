import { readFile } from "node:fs/promises";
import { applyApproved, buildQueue, queueSchema } from "../sim/review-queue.js";
import {
  ACTIVE_CONFIG,
  type CommandContext,
  loadActiveConfig,
  REPORT_DIR,
  writeJson,
} from "./context.js";
import { evaluateActiveConfig } from "./evaluate-active.js";

/** Writes the proposals of one evaluation to a file, for a person to decide on. */
export async function reviewQueueCommand(context: CommandContext): Promise<void> {
  const { evaluation } = await evaluateActiveConfig(context);
  const queue = buildQueue(evaluation, new Date().toISOString());
  const file = `${REPORT_DIR}/review-queue.json`;
  await writeJson(file, queue);
  console.log(
    `${queue.items.length} proposals waiting for review in ${file}.\n` +
      `Set "decision" to "approve" or "reject" on each, then run: review-apply`,
  );
}

/** Applies the proposals a person approved. */
export async function reviewApplyCommand({ values }: CommandContext): Promise<void> {
  const file = values.file ?? `${REPORT_DIR}/review-queue.json`;
  const queue = queueSchema.parse(JSON.parse(await readFile(file, "utf8")));
  const { config, applied, skipped } = applyApproved(await loadActiveConfig(), queue);
  await writeJson(ACTIVE_CONFIG, config);
  console.log(
    `Applied ${applied.length} approved proposals (${applied.join(", ") || "none"}); ` +
      `${skipped.length} not approved. New config: ${ACTIVE_CONFIG}`,
  );
}
