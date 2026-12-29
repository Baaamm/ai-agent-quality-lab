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

/** A gauge with its HELP and TYPE header, followed by one line per sample. */
const gauge = (name: string, help: string, samples: string[]): string[] => [
  `# HELP ${name} ${help}`,
  `# TYPE ${name} gauge`,
  ...samples.map((sample) => `${name}${sample}`),
];

function qualityScores({ summary }: EvalMetricsInput, config: string): string[] {
  const skipped = new Set<string>(summary.skipped);
  const suites = SCORE_KEYS.filter((key) => !skipped.has(key)).map(
    (key) => `{suite="${key}",${config}} ${summary[key]}`,
  );
  return gauge(
    "ai_agent_quality_lab_quality_score",
    "Score of one test suite in the last evaluation (0 to 1).",
    [`{suite="overall",${config}} ${summary.overall}`, ...suites],
  );
}

function holdoutScores({ summary }: EvalMetricsInput, config: string): string[] {
  return gauge(
    "ai_agent_quality_lab_holdout_score",
    "Hold-out retrieval and answer metrics (0 to 1).",
    Object.entries(summary.holdout).map(
      ([metric, value]) => `{metric="${metric}",${config}} ${value}`,
    ),
  );
}

function findingCounts({ findings }: EvalMetricsInput, config: string): string[] {
  const bySeverity = new Map<string, number>();
  for (const finding of findings) {
    bySeverity.set(finding.severity, (bySeverity.get(finding.severity) ?? 0) + 1);
  }
  return gauge(
    "ai_agent_quality_lab_findings",
    "Open findings of the last evaluation by severity.",
    [...bySeverity]
      .sort()
      .map(([severity, count]) => `{severity="${escapeLabel(severity)}",${config}} ${count}`),
  );
}

export function renderEvalMetrics(input: EvalMetricsInput): string {
  const config = `config="${escapeLabel(input.configId)}"`;
  const lines = [
    ...qualityScores(input, config),
    ...holdoutScores(input, config),
    ...findingCounts(input, config),
    ...gauge(
      "ai_agent_quality_lab_eval_last_success_timestamp_seconds",
      "Unix time of the last finished evaluation.",
      [` ${Math.floor(input.finishedAt.getTime() / 1000)}`],
    ),
    ...gauge("ai_agent_quality_lab_eval_duration_seconds", "Duration of the last evaluation.", [
      ` ${input.durationSeconds}`,
    ]),
  ];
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
