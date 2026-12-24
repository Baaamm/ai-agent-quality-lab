import { applyPatch, type SystemConfig } from "../config/system-config.js";
import type { Evaluation } from "./evaluate.js";
import { propose } from "./optimizer.js";

/**
 * Human review of optimizer proposals as a file. The optimizer writes what it would change and
 * why; a person sets each decision; `applyApproved` turns the approved patches into a new
 * configuration. Nothing changes the system by itself, which is how a production setup should work.
 */
export type Decision = "pending" | "approve" | "reject";

export interface QueueItem {
  id: string;
  title: string;
  rationale: string;
  findings: string[];
  patch: unknown;
  decision: Decision;
}

export interface Queue {
  createdAt: string;
  /** Overall score of the configuration the proposals were made for. */
  baseOverall: number;
  items: QueueItem[];
}

export function buildQueue(evaluation: Evaluation, createdAt: string): Queue {
  const items = propose(evaluation.findings, evaluation.config, new Set())
    // Test-data growth is not a configuration change; it has its own review (golden-apply).
    .filter((proposal) => proposal.kind === "config")
    .map((proposal) => ({
      id: proposal.id,
      title: proposal.title,
      rationale: proposal.rationale,
      findings: proposal.findings,
      patch: proposal.patch,
      decision: "pending" as const,
    }));
  return { createdAt, baseOverall: evaluation.summary.overall, items };
}

export function applyApproved(
  config: SystemConfig,
  queue: Queue,
): { config: SystemConfig; applied: string[]; skipped: string[] } {
  let next = config;
  const applied: string[] = [];
  const skipped: string[] = [];
  for (const item of queue.items) {
    if (item.decision !== "approve") {
      skipped.push(item.id);
      continue;
    }
    // A patch that no longer fits (the schema changed, or the file was edited) fails loudly.
    next = applyPatch(next, item.patch as Parameters<typeof applyPatch>[1]);
    applied.push(item.id);
  }
  return { config: next, applied, skipped };
}
