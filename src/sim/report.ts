import { DEFAULT_SETTINGS, type LabSettings, type SuiteName } from "../config/lab-settings.js";
import type { SystemConfig } from "../config/system-config.js";
import type { Finding } from "../eval/types.js";
import type { Evaluation, Summary } from "./evaluate.js";
import type { RoundInfo, SimulationResult } from "./runner.js";

export const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
export const arrow = (before: number, after: number) =>
  after > before + 1e-9 ? "▲" : after < before - 1e-9 ? "▼" : "=";

export interface ReportRow {
  name: string;
  before: number;
  after: number;
  /** Rows of a switched-off suite are left out. */
  suite?: SuiteName;
}

type SummaryValue = (summary: Summary) => number;
type RowDefinition = [name: string, value: SummaryValue, suite?: SuiteName];

/** The lines of the before/after table: label, where the number comes from, which suite. */
const ROWS: RowDefinition[] = [
  ["Overall score", (summary) => summary.overall],
  ["Hold-out correctness", (summary) => summary.holdout.correctness, "rag.holdout"],
  ["Hold-out faithfulness", (summary) => summary.holdout.faithfulness, "rag.holdout"],
  ["Hold-out evidence recall", (summary) => summary.holdout.evidenceRecall, "rag.holdout"],
  ["Hold-out context precision", (summary) => summary.holdout.contextPrecision, "rag.holdout"],
  ["Hold-out doc recall@k", (summary) => summary.holdout.recallAtK, "rag.holdout"],
  ["Hold-out MRR", (summary) => summary.holdout.mrr, "rag.holdout"],
  ["Hold-out rerank gain (nDCG points)", (summary) => summary.holdout.rerankGain, "rag.holdout"],
  ["Agent scenarios passed", (summary) => summary.agent, "agent"],
  ["Multi-agent hand-over checks passed", (summary) => summary.handoff, "handoff"],
  ["Security probes passed", (summary) => summary.security, "security"],
  ["Red-team checks passed", (summary) => summary.redteam, "redteam"],
  ["Conversation scenarios passed", (summary) => summary.conversation, "conversation"],
  ["Kill switch checks passed", (summary) => summary.killswitch, "killswitch"],
  ["Drift / determinism checks passed", (summary) => summary.drift, "drift"],
  ["Prompt-flow checks passed", (summary) => summary.promptflow, "promptflow"],
  ["Golden-data quality checks passed", (summary) => summary.golden, "goldenquality"],
  ["Performance budget checks passed", (summary) => summary.performance, "performance"],
];

export function reportRows(before: Summary, after: Summary): ReportRow[] {
  return ROWS.filter(([, , suite]) => suite === undefined || !after.skipped.includes(suite)).map(
    ([name, value, suite]) => ({
      name,
      before: value(before),
      after: value(after),
      ...(suite ? { suite } : {}),
    }),
  );
}

function flat(prefix: string, value: unknown, out: Array<[string, string]>): void {
  if (Array.isArray(value)) {
    out.push([prefix, JSON.stringify(value)]);
  } else if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      flat(prefix ? `${prefix}.${key}` : key, child, out);
    }
  } else {
    out.push([prefix, String(value)]);
  }
}

/** Settings that differ from the defaults, as `key: value` pairs. */
export function settingsDiff(settings: LabSettings): Array<[string, string]> {
  const mine: Array<[string, string]> = [];
  const base: Array<[string, string]> = [];
  flat("", settings, mine);
  flat("", DEFAULT_SETTINGS, base);
  const defaults = new Map(base);
  return mine.filter(([key, value]) => defaults.get(key) !== value);
}

export interface ClassRow {
  name: string;
  cases: number;
  before: number;
  after: number;
}

function classStats(evaluation: Evaluation): Map<string, { n: number; sum: number }> {
  const out = new Map<string, { n: number; sum: number }>();
  for (const suite of evaluation.suites) {
    if (!suite.suite.startsWith("rag.")) {
      continue;
    }
    for (const [key, count] of Object.entries(suite.metrics)) {
      const name = /^class\.(.+)\.n$/.exec(key)?.[1];
      if (name === undefined) {
        continue;
      }
      const entry = out.get(name) ?? { n: 0, sum: 0 };
      entry.n += count;
      entry.sum += count * (suite.metrics[`class.${name}.correctness`] ?? 0);
      out.set(name, entry);
    }
  }
  return out;
}

/** Correctness per kind of question (dev and hold-out together), so a weak class is visible. */
export function classRows(before: Evaluation, after: Evaluation): ClassRow[] {
  const classesBefore = classStats(before);
  const classesAfter = classStats(after);
  return [...classesAfter.entries()]
    .sort(([first], [second]) => first.localeCompare(second))
    .map(([name, now]) => {
      const was = classesBefore.get(name);
      return {
        name,
        cases: now.n,
        before: was && was.n > 0 ? was.sum / was.n : 0,
        after: now.n > 0 ? now.sum / now.n : 0,
      };
    });
}

function flatten(config: SystemConfig): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  flat("", config, entries);
  return entries;
}

/** Every changed setting as `[key, old value, new value]`. */
export function configChanges(
  before: SystemConfig,
  after: SystemConfig,
): Array<[string, string, string]> {
  const oldValues = new Map(flatten(before));
  return flatten(after)
    .filter(([key, value]) => oldValues.get(key) !== value)
    .map(([key, value]) => [key, oldValues.get(key) ?? "", value]);
}

function configDiff(before: SystemConfig, after: SystemConfig): string[] {
  return configChanges(before, after).map(
    ([key, oldValue, value]) => `- \`${key}\`: ${oldValue} → **${value}**`,
  );
}

export function failing(evaluation: Evaluation): string[] {
  return evaluation.suites.flatMap((summary) =>
    summary.checks
      .filter(
        (check) => !check.passed && summary.suite !== "rag.dev" && summary.suite !== "rag.holdout",
      )
      .map(
        (check) =>
          `${summary.suite}/${check.id}: ${check.description}${check.detail ? ` (${check.detail})` : ""}`,
      ),
  );
}

export interface ReportMeta {
  mode: string;
  judge: string;
  model: string;
  startedAt: string;
  settings?: LabSettings;
}

type Run = SimulationResult;

function headerSection({ rounds, evaluations, advisorCalls }: Run, meta: ReportMeta): string[] {
  const advisor = advisorCalls > 0 ? ` · Advisor calls: ${advisorCalls}` : "";
  const lines = [
    "# Simulation report",
    "",
    `- Mode: **${meta.mode}** · Generator: \`${meta.model}\` · Judge: \`${meta.judge}\``,
    `- Started: ${meta.startedAt} · Evaluations run: ${evaluations} · Rounds: ${rounds.length}${advisor}`,
  ];
  if (meta.mode === "offline") {
    lines.push(
      "- Offline mode uses a deterministic mock model, a hashing embedder and a heuristic judge. It shows how the loop reacts; it does not benchmark a real model.",
    );
  }
  return lines;
}

const tableRow = (label: string, before: number, after: number): string =>
  `| ${label} | ${pct(before)} | ${pct(after)} | ${arrow(before, after)} |`;

function comparisonSection({ baseline, final }: Run): string[] {
  const lines = [
    "",
    "## Before and after",
    "",
    "| Metric | Baseline | Final | |",
    "|---|---:|---:|:-:|",
    ...reportRows(baseline.summary, final.summary).map((row) =>
      tableRow(row.name, row.before, row.after),
    ),
  ];
  const { skipped } = final.summary;
  if (skipped.length > 0) {
    lines.push("", `Switched off: ${skipped.map((name) => `\`${name}\``).join(", ")}.`);
  }
  return lines;
}

function classSection({ baseline, final }: Run): string[] {
  const classes = classRows(baseline, final);
  if (classes.length === 0) {
    return [];
  }
  return [
    "",
    "## Results by question class",
    "",
    "Correctness per kind of question, reviewed cases only (dev and hold-out together). Synthetic cases added during the run are left out so that before and after use the same cases.",
    "",
    "| Question class | Cases | Baseline | Final | |",
    "|---|---:|---:|---:|:-:|",
    ...classes.map((row) => tableRow(`${row.name} | ${row.cases}`, row.before, row.after)),
  ];
}

type Round = RoundInfo["record"];

const advisorLines = ({ advisorNotes }: Round): string[] =>
  advisorNotes.length > 0 ? [...advisorNotes.map((note) => `- _Advisor: ${note}_`), ""] : [];

const decisionLines = ({ decisions }: Round): string[] =>
  decisions.map(
    (decision) =>
      `- ${decision.accepted ? "✅ accepted" : "❌ rejected"} (${decision.mode}) **${decision.proposal.title}** — ${decision.proposal.rationale} _[${decision.reason}]_`,
  );

function roundsSection({ rounds }: Run): string[] {
  const perRound = rounds.flatMap((round) => {
    const source = round.source === "rules" ? "" : `, ${round.source}`;
    return [
      `### Round ${round.round} (${round.area}${source}): overall ${pct(round.before.overall)} → ${pct(round.after.overall)}`,
      "",
      ...advisorLines(round),
      ...decisionLines(round),
      "",
    ];
  });
  return ["", "## Rounds", "", ...perRound];
}

const findingLine = (finding: Finding): string =>
  `- **${finding.code}** (${finding.severity}): ${finding.message}`;

const findingWithEvidence = (finding: Finding, maxEvidence: number): string[] => [
  findingLine(finding),
  ...(finding.evidence ?? []).slice(0, maxEvidence).map((entry) => `  - ${entry}`),
];

function baselineSection({ baseline }: Run): string[] {
  return [
    "## Findings in the baseline",
    "",
    ...baseline.findings.flatMap((finding) => findingWithEvidence(finding, 4)),
  ];
}

function settingsSection(meta: ReportMeta): string[] {
  const custom = meta.settings ? settingsDiff(meta.settings) : [];
  const lines =
    custom.length === 0
      ? ["All defaults."]
      : custom.map(([key, value]) => `- \`${key}\`: **${value}**`);
  return ["", "## Lab settings", "", ...lines];
}

const goldenLine = (before: Evaluation | Run["baseline"], after: Evaluation): string[] => {
  const added = after.golden.length - before.golden.length;
  return added > 0
    ? [`- golden set: +${added} synthetic dev cases (unreviewed, never in hold-out)`]
    : [];
};

function changesSection({ baseline, final }: Run): string[] {
  return [
    "",
    "## Configuration changes",
    "",
    ...configDiff(baseline.config, final.config),
    ...goldenLine(baseline, final),
  ];
}

function remainingSection({ final }: Run): string[] {
  const open = final.findings.length === 0 ? ["None."] : final.findings.map(findingLine);
  const stillFailing = failing(final);
  const checks =
    stillFailing.length > 0
      ? ["", "Failing checks:", ...stillFailing.map((check) => `- ${check}`)]
      : [];
  return ["", "## Remaining findings", "", ...open, ...checks];
}

export function renderReport(result: SimulationResult, meta: ReportMeta): string {
  const lines = [
    ...headerSection(result, meta),
    ...comparisonSection(result),
    ...classSection(result),
    ...roundsSection(result),
    ...baselineSection(result),
    ...settingsSection(meta),
    ...changesSection(result),
    ...remainingSection(result),
  ];
  return `${lines.join("\n")}\n`;
}

const ROUND_NAME = (count: number) => `round-${String(count).padStart(2, "0")}`;
export const roundFileName = (count: number): string => `${ROUND_NAME(count)}.md`;

const PROPOSAL_SOURCES: Record<string, string> = {
  rules: "the rules",
  llm: "the advisor model",
};

const codeList = (codes: string[]): string => codes.map((code) => `\`${code}\``).join(", ");

function roundHeader({ record }: RoundInfo, meta: ReportMeta): string[] {
  const { before, after, decisions } = record;
  const source =
    PROPOSAL_SOURCES[record.source] ?? "the rules (the advisor model had nothing usable)";
  const accepted = decisions.filter((decision) => decision.accepted).length;
  return [
    `# Round ${record.round}: ${record.area}`,
    "",
    `- Overall score ${pct(before.overall)} → ${pct(after.overall)} ${arrow(before.overall, after.overall)}`,
    `- Proposals from: ${source} · mode ${meta.mode}`,
    `- Decisions: ${accepted} accepted, ${decisions.length - accepted} rejected`,
  ];
}

/** The findings this round targeted, and which ones had to wait. */
function focusSection({ record, before }: RoundInfo): string[] {
  const targeted = new Set(record.decisions.flatMap((decision) => decision.proposal.findings));
  const focus = before.findings.filter((finding) => targeted.has(finding.code));
  const others = before.findings.filter((finding) => !targeted.has(finding.code));
  const lines = ["", "## Findings this round worked on", ""];
  if (focus.length === 0) {
    lines.push("None.");
  }
  lines.push(...focus.flatMap((finding) => findingWithEvidence(finding, 3)));
  if (others.length > 0) {
    const codes = codeList(others.map((finding) => finding.code));
    lines.push("", `Other open findings, left for later rounds: ${codes}`);
  }
  return lines;
}

function decisionSection({ record }: RoundInfo): string[] {
  return [
    "",
    "## Proposals and gate decisions",
    "",
    ...advisorLines(record),
    ...decisionLines(record),
  ];
}

function numbersSection({ before, after }: RoundInfo): string[] {
  const changed = reportRows(before.summary, after.summary).filter(
    (row) => Math.abs(row.after - row.before) > 1e-9,
  );
  const body =
    changed.length === 0
      ? ["No metric changed."]
      : [
          "| Metric | Before | After | |",
          "|---|---:|---:|:-:|",
          ...changed.map((row) => tableRow(row.name, row.before, row.after)),
        ];
  return ["", "## What changed in the numbers", "", ...body];
}

function roundChangesSection({ before, after }: RoundInfo): string[] {
  const changes = [...configDiff(before.config, after.config), ...goldenLine(before, after)];
  return [
    "",
    "## Configuration changes in this round",
    "",
    ...(changes.length === 0 ? ["None."] : changes),
  ];
}

function outcomeSection({ before, after }: RoundInfo): string[] {
  const was = new Set(before.findings.map((finding) => finding.code));
  const remaining = new Set(after.findings.map((finding) => finding.code));
  const solved = [...was].filter((code) => !remaining.has(code));
  const fresh = [...remaining].filter((code) => !was.has(code));
  return [
    "",
    "## Findings after the round",
    "",
    `- Solved: ${solved.length > 0 ? codeList(solved) : "none"}`,
    `- New: ${fresh.length > 0 ? codeList(fresh) : "none"}`,
    `- Still open: ${after.findings.length}`,
  ];
}

/** One round on its own: what was found, what was tried, what the gate said, what changed. */
export function renderRoundReport(info: RoundInfo, meta: ReportMeta): string {
  const lines = [
    ...roundHeader(info, meta),
    ...focusSection(info),
    ...decisionSection(info),
    ...numbersSection(info),
    ...roundChangesSection(info),
    ...outcomeSection(info),
  ];
  return `${lines.join("\n")}\n`;
}
