import type { Provenance } from "../util/provenance.js";
import type { Analysis } from "./simulate.js";

export interface SimulationOutcome {
  /** Questions sent to the bot. */
  sent: number;
  /** Turns read back from Langfuse. */
  read: number;
  /** Share of not understood turns above which the alarm fires. */
  threshold: number;
  analysis: Analysis;
}

function optimizerLines({ proposal }: Analysis): string[] {
  if (!proposal) {
    return [];
  }
  const { before, after, total } = proposal.holdout;
  return [
    `- optimizer: ${proposal.changes.join(", ") || "no change"}`,
    `- hold-out: ${before} to ${after} of ${total}`,
    `- gate: ${proposal.accepted ? "accepted" : "rejected"}`,
  ];
}

/** The text a person reads in the workflow summary. */
export function formatReport({ sent, read, threshold, analysis }: SimulationOutcome): string {
  return [
    "## Travel bot simulation",
    `- questions sent: ${sent}, read back from Langfuse: ${read}`,
    `- not understood: ${(analysis.rate * 100).toFixed(1)} % (alarm above ${threshold * 100} %)`,
    `- alarm: ${analysis.alarm ? "yes" : "no"}, new cases: ${analysis.newCases.length}`,
    ...optimizerLines(analysis),
  ].join("\n");
}

/** One row of the history that the workflow keeps in the branch "results". */
export function resultRecord(
  { sent, read, analysis }: SimulationOutcome,
  env: NodeJS.ProcessEnv = process.env,
  provenance?: Provenance,
) {
  return {
    date: new Date().toISOString(),
    commit: env.GITHUB_SHA ?? null,
    run: env.GITHUB_RUN_ID ?? null,
    classifier: env.LLM_PROVIDER || "rules",
    sent,
    read,
    notUnderstood: Number(analysis.rate.toFixed(3)),
    alarm: analysis.alarm,
    holdout: analysis.proposal?.holdout ?? null,
    accepted: analysis.proposal?.accepted ?? false,
    ...(provenance ? { provenance } : {}),
  };
}
