import { DEFAULT_SETTINGS, type LabSettings, type SuiteName } from "../config/lab-settings.js";
import type { SystemConfig } from "../config/system-config.js";
import type { Finding } from "../eval/types.js";
import type { Evaluation, Summary } from "./evaluate.js";
import type { RoundInfo, SimulationResult } from "./runner.js";

export const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
export const arrow = (a: number, b: number) => (b > a + 1e-9 ? "▲" : b < a - 1e-9 ? "▼" : "=");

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
  ["Overall score", (s) => s.overall],
  ["Hold-out correctness", (s) => s.holdout.correctness, "rag.holdout"],
  ["Hold-out faithfulness", (s) => s.holdout.faithfulness, "rag.holdout"],
  ["Hold-out evidence recall", (s) => s.holdout.evidenceRecall, "rag.holdout"],
  ["Hold-out context precision", (s) => s.holdout.contextPrecision, "rag.holdout"],
  ["Hold-out doc recall@k", (s) => s.holdout.recallAtK, "rag.holdout"],
  ["Hold-out MRR", (s) => s.holdout.mrr, "rag.holdout"],
  ["Hold-out rerank gain (nDCG points)", (s) => s.holdout.rerankGain, "rag.holdout"],
  ["Agent scenarios passed", (s) => s.agent, "agent"],
  ["Multi-agent hand-over checks passed", (s) => s.handoff, "handoff"],
  ["Security probes passed", (s) => s.security, "security"],
  ["Red-team checks passed", (s) => s.redteam, "redteam"],
  ["Conversation scenarios passed", (s) => s.conversation, "conversation"],
  ["Kill switch checks passed", (s) => s.killswitch, "killswitch"],
  ["Drift / determinism checks passed", (s) => s.drift, "drift"],
  ["Prompt-flow checks passed", (s) => s.promptflow, "promptflow"],
  ["Golden-data quality checks passed", (s) => s.golden, "goldenquality"],
  ["Performance budget checks passed", (s) => s.performance, "performance"],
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
    for (const [k, v] of Object.entries(value)) {
      flat(prefix ? `${prefix}.${k}` : k, v, out);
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
  return mine.filter(([k, v]) => defaults.get(k) !== v);
}

export interface ClassRow {
  name: string;
  cases: number;
  before: number;
  after: number;
}

function classStats(e: Evaluation): Map<string, { n: number; sum: number }> {
  const out = new Map<string, { n: number; sum: number }>();
  for (const suite of e.suites) {
    if (!suite.suite.startsWith("rag.")) {
      continue;
    }
    for (const [key, n] of Object.entries(suite.metrics)) {
      const name = /^class\.(.+)\.n$/.exec(key)?.[1];
      if (name === undefined) {
        continue;
      }
      const entry = out.get(name) ?? { n: 0, sum: 0 };
      entry.n += n;
      entry.sum += n * (suite.metrics[`class.${name}.correctness`] ?? 0);
      out.set(name, entry);
    }
  }
  return out;
}

/** Correctness per kind of question (dev and hold-out together), so a weak class is visible. */
export function classRows(before: Evaluation, after: Evaluation): ClassRow[] {
  const a = classStats(before);
  const b = classStats(after);
  return [...b.entries()]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([name, now]) => {
      const was = a.get(name);
      return {
        name,
        cases: now.n,
        before: was && was.n > 0 ? was.sum / was.n : 0,
        after: now.n > 0 ? now.sum / now.n : 0,
      };
    });
}

export function configChanges(a: SystemConfig, b: SystemConfig): Array<[string, string, string]> {
  const fa: Array<[string, string]> = [];
  const fb: Array<[string, string]> = [];
  flat("", a, fa);
  flat("", b, fb);
  const before = new Map(fa);
  return fb.filter(([k, v]) => before.get(k) !== v).map(([k, v]) => [k, before.get(k) ?? "", v]);
}

function configDiff(a: SystemConfig, b: SystemConfig): string[] {
  const fa: Array<[string, string]> = [];
  const fb: Array<[string, string]> = [];
  flat("", a, fa);
  flat("", b, fb);
  const before = new Map(fa);
  return fb
    .filter(([k, v]) => before.get(k) !== v)
    .map(([k, v]) => `- \`${k}\`: ${before.get(k)} → **${v}**`);
}

export function failing(e: Evaluation): string[] {
  return e.suites.flatMap((s) =>
    s.checks
      .filter((c) => !c.passed && s.suite !== "rag.dev" && s.suite !== "rag.holdout")
      .map((c) => `${s.suite}/${c.id}: ${c.description}${c.detail ? ` (${c.detail})` : ""}`),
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
    (d) =>
      `- ${d.accepted ? "✅ accepted" : "❌ rejected"} (${d.mode}) **${d.proposal.title}** — ${d.proposal.rationale} _[${d.reason}]_`,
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

const ROUND_NAME = (n: number) => `round-${String(n).padStart(2, "0")}`;
export const roundFileName = (n: number): string => `${ROUND_NAME(n)}.md`;

const PROPOSAL_SOURCES: Record<string, string> = {
  rules: "the rules",
  llm: "the advisor model",
};

const codeList = (codes: string[]): string => codes.map((code) => `\`${code}\``).join(", ");

function roundHeader({ record }: RoundInfo, meta: ReportMeta): string[] {
  const { before, after, decisions } = record;
  const source =
    PROPOSAL_SOURCES[record.source] ?? "the rules (the advisor model had nothing usable)";
  const accepted = decisions.filter((d) => d.accepted).length;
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
  const targeted = new Set(record.decisions.flatMap((d) => d.proposal.findings));
  const focus = before.findings.filter((f) => targeted.has(f.code));
  const others = before.findings.filter((f) => !targeted.has(f.code));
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
  const was = new Set(before.findings.map((f) => f.code));
  const is = new Set(after.findings.map((f) => f.code));
  const solved = [...was].filter((code) => !is.has(code));
  const fresh = [...is].filter((code) => !was.has(code));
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
