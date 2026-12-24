import type { Finding } from "../eval/types.js";
import type { Summary } from "../sim/evaluate.js";

/**
 * Turns one evaluation into Prometheus text, so quality can be alerted on like latency.
 * Scores are in 0..1. Suites that did not run are left out instead of reported as zero.
 */
export interface EvalMetricsInput {
  summary: Summary;
  findings: Finding[];
  durationSeconds: number;
  finishedAt: Date;
  /** Label that identifies which configuration was measured (a short hash or version). */
  configId: string;
}

const SCORE_KEYS = [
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

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

export function renderEvalMetrics(input: EvalMetricsInput): string {
  const { summary } = input;
  const skipped = new Set<string>(summary.skipped);
  const config = `config="${escapeLabel(input.configId)}"`;
  const lines: string[] = [];

  lines.push(
    "# HELP llm_eval_lab_quality_score Score of one test suite in the last evaluation (0 to 1).",
  );
  lines.push("# TYPE llm_eval_lab_quality_score gauge");
  lines.push(`llm_eval_lab_quality_score{suite="overall",${config}} ${summary.overall}`);
  for (const key of SCORE_KEYS) {
    if (skipped.has(key)) {
      continue;
    }
    lines.push(`llm_eval_lab_quality_score{suite="${key}",${config}} ${summary[key]}`);
  }

  lines.push("# HELP llm_eval_lab_holdout_score Hold-out retrieval and answer metrics (0 to 1).");
  lines.push("# TYPE llm_eval_lab_holdout_score gauge");
  for (const [metric, value] of Object.entries(summary.holdout)) {
    lines.push(`llm_eval_lab_holdout_score{metric="${metric}",${config}} ${value}`);
  }

  const bySeverity = new Map<string, number>();
  for (const finding of input.findings) {
    bySeverity.set(finding.severity, (bySeverity.get(finding.severity) ?? 0) + 1);
  }
  lines.push("# HELP llm_eval_lab_findings Open findings of the last evaluation by severity.");
  lines.push("# TYPE llm_eval_lab_findings gauge");
  for (const [severity, count] of [...bySeverity].sort()) {
    lines.push(`llm_eval_lab_findings{severity="${escapeLabel(severity)}",${config}} ${count}`);
  }

  lines.push(
    "# HELP llm_eval_lab_eval_last_success_timestamp_seconds Unix time of the last finished evaluation.",
  );
  lines.push("# TYPE llm_eval_lab_eval_last_success_timestamp_seconds gauge");
  lines.push(
    `llm_eval_lab_eval_last_success_timestamp_seconds ${Math.floor(input.finishedAt.getTime() / 1000)}`,
  );
  lines.push("# HELP llm_eval_lab_eval_duration_seconds Duration of the last evaluation.");
  lines.push("# TYPE llm_eval_lab_eval_duration_seconds gauge");
  lines.push(`llm_eval_lab_eval_duration_seconds ${input.durationSeconds}`);
  return `${lines.join("\n")}\n`;
}

/** Pushes the text to a Prometheus Pushgateway. The job name keeps one group of series per job. */
export async function pushMetrics(
  baseUrl: string,
  job: string,
  body: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = `${baseUrl.replace(/\/+$/, "")}/metrics/job/${encodeURIComponent(job)}`;
  const res = await fetchImpl(url, {
    method: "PUT",
    headers: { "content-type": "text/plain; version=0.0.4" },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Pushgateway answered ${res.status} for ${url}`);
  }
}
