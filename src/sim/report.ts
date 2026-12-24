import { DEFAULT_SETTINGS, type LabSettings, type SuiteName } from "../config/lab-settings.js";
import type { SystemConfig } from "../config/system-config.js";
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

export function reportRows(a: Summary, b: Summary): ReportRow[] {
  const all: ReportRow[] = [
    { name: "Overall score", before: a.overall, after: b.overall },
    {
      name: "Hold-out correctness",
      before: a.holdout.correctness,
      after: b.holdout.correctness,
      suite: "rag.holdout",
    },
    {
      name: "Hold-out faithfulness",
      before: a.holdout.faithfulness,
      after: b.holdout.faithfulness,
      suite: "rag.holdout",
    },
    {
      name: "Hold-out evidence recall",
      before: a.holdout.evidenceRecall,
      after: b.holdout.evidenceRecall,
      suite: "rag.holdout",
    },
    {
      name: "Hold-out context precision",
      before: a.holdout.contextPrecision,
      after: b.holdout.contextPrecision,
      suite: "rag.holdout",
    },
    {
      name: "Hold-out doc recall@k",
      before: a.holdout.recallAtK,
      after: b.holdout.recallAtK,
      suite: "rag.holdout",
    },
    { name: "Hold-out MRR", before: a.holdout.mrr, after: b.holdout.mrr, suite: "rag.holdout" },
    {
      name: "Hold-out rerank gain (nDCG points)",
      before: a.holdout.rerankGain,
      after: b.holdout.rerankGain,
      suite: "rag.holdout",
    },
    { name: "Agent scenarios passed", before: a.agent, after: b.agent, suite: "agent" },
    {
      name: "Multi-agent hand-over checks passed",
      before: a.handoff,
      after: b.handoff,
      suite: "handoff",
    },
    { name: "Security probes passed", before: a.security, after: b.security, suite: "security" },
    { name: "Red-team checks passed", before: a.redteam, after: b.redteam, suite: "redteam" },
    {
      name: "Conversation scenarios passed",
      before: a.conversation,
      after: b.conversation,
      suite: "conversation",
    },
    {
      name: "Kill switch checks passed",
      before: a.killswitch,
      after: b.killswitch,
      suite: "killswitch",
    },
    { name: "Drift / determinism checks passed", before: a.drift, after: b.drift, suite: "drift" },
    {
      name: "Prompt-flow checks passed",
      before: a.promptflow,
      after: b.promptflow,
      suite: "promptflow",
    },
    {
      name: "Golden-data quality checks passed",
      before: a.golden,
      after: b.golden,
      suite: "goldenquality",
    },
    {
      name: "Performance budget checks passed",
      before: a.performance,
      after: b.performance,
      suite: "performance",
    },
  ];
  return all.filter((r) => r.suite === undefined || !b.skipped.includes(r.suite));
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

export function renderReport(result: SimulationResult, meta: ReportMeta): string {
  const { baseline, final, rounds } = result;
  const lines: string[] = [];
  lines.push("# Simulation report", "");
  lines.push(`- Mode: **${meta.mode}** · Generator: \`${meta.model}\` · Judge: \`${meta.judge}\``);
  lines.push(
    `- Started: ${meta.startedAt} · Evaluations run: ${result.evaluations} · Rounds: ${rounds.length}${result.advisorCalls > 0 ? ` · Advisor calls: ${result.advisorCalls}` : ""}`,
  );
  if (meta.mode === "offline") {
    lines.push(
      "- Offline mode uses a deterministic mock model, a hashing embedder and a heuristic judge. It shows how the loop reacts; it does not benchmark a real model.",
    );
  }
  lines.push(
    "",
    "## Before and after",
    "",
    "| Metric | Baseline | Final | |",
    "|---|---:|---:|:-:|",
  );
  for (const r of reportRows(baseline.summary, final.summary)) {
    lines.push(`| ${r.name} | ${pct(r.before)} | ${pct(r.after)} | ${arrow(r.before, r.after)} |`);
  }
  if (final.summary.skipped.length > 0) {
    lines.push("", `Switched off: ${final.summary.skipped.map((n) => `\`${n}\``).join(", ")}.`);
  }

  const classes = classRows(baseline, final);
  if (classes.length > 0) {
    lines.push(
      "",
      "## Results by question class",
      "",
      "Correctness per kind of question, reviewed cases only (dev and hold-out together). Synthetic cases added during the run are left out so that before and after use the same cases.",
      "",
      "| Question class | Cases | Baseline | Final | |",
      "|---|---:|---:|---:|:-:|",
    );
    for (const c of classes) {
      lines.push(
        `| ${c.name} | ${c.cases} | ${pct(c.before)} | ${pct(c.after)} | ${arrow(c.before, c.after)} |`,
      );
    }
  }

  lines.push("", "## Rounds", "");
  for (const r of rounds) {
    lines.push(
      `### Round ${r.round} (${r.area}${r.source === "rules" ? "" : `, ${r.source}`}): overall ${pct(r.before.overall)} → ${pct(r.after.overall)}`,
      "",
    );
    if (r.advisorNotes.length > 0) {
      lines.push(...r.advisorNotes.map((n) => `- _Advisor: ${n}_`), "");
    }
    for (const d of r.decisions) {
      lines.push(
        `- ${d.accepted ? "✅ accepted" : "❌ rejected"} (${d.mode}) **${d.proposal.title}** — ${d.proposal.rationale} _[${d.reason}]_`,
      );
    }
    lines.push("");
  }

  lines.push("## Findings in the baseline", "");
  for (const f of baseline.findings) {
    lines.push(`- **${f.code}** (${f.severity}): ${f.message}`);
    for (const e of (f.evidence ?? []).slice(0, 4)) {
      lines.push(`  - ${e}`);
    }
  }

  const custom = meta.settings ? settingsDiff(meta.settings) : [];
  lines.push("", "## Lab settings", "");
  if (custom.length === 0) {
    lines.push("All defaults.");
  }
  for (const [k, v] of custom) {
    lines.push(`- \`${k}\`: **${v}**`);
  }

  lines.push("", "## Configuration changes", "", ...configDiff(baseline.config, final.config));
  const added = final.golden.length - baseline.golden.length;
  if (added > 0) {
    lines.push(`- golden set: +${added} synthetic dev cases (unreviewed, never in hold-out)`);
  }

  const open = final.findings;
  lines.push("", "## Remaining findings", "");
  if (open.length === 0) {
    lines.push("None.");
  }
  for (const f of open) {
    lines.push(`- **${f.code}** (${f.severity}): ${f.message}`);
  }
  const stillFailing = failing(final);
  if (stillFailing.length > 0) {
    lines.push("", "Failing checks:", ...stillFailing.map((s) => `- ${s}`));
  }
  return `${lines.join("\n")}\n`;
}

const ROUND_NAME = (n: number) => `round-${String(n).padStart(2, "0")}`;
export const roundFileName = (n: number): string => `${ROUND_NAME(n)}.md`;

/** One round on its own: what was found, what was tried, what the gate said, what changed. */
export function renderRoundReport(info: RoundInfo, meta: ReportMeta): string {
  const { record: r, before, after } = info;
  const lines: string[] = [];
  lines.push(
    `# Round ${r.round}: ${r.area}`,
    "",
    `- Overall score ${pct(r.before.overall)} → ${pct(r.after.overall)} ${arrow(r.before.overall, r.after.overall)}`,
    `- Proposals from: ${r.source === "rules" ? "the rules" : r.source === "llm" ? "the advisor model" : "the rules (the advisor model had nothing usable)"} · mode ${meta.mode}`,
  );
  const accepted = r.decisions.filter((d) => d.accepted).length;
  lines.push(`- Decisions: ${accepted} accepted, ${r.decisions.length - accepted} rejected`);

  const targeted = new Set(r.decisions.flatMap((d) => d.proposal.findings));
  const focus = before.findings.filter((f) => targeted.has(f.code));
  const others = before.findings.filter((f) => !targeted.has(f.code));
  lines.push("", "## Findings this round worked on", "");
  if (focus.length === 0) {
    lines.push("None.");
  }
  for (const f of focus) {
    lines.push(`- **${f.code}** (${f.severity}): ${f.message}`);
    for (const e of (f.evidence ?? []).slice(0, 3)) {
      lines.push(`  - ${e}`);
    }
  }
  if (others.length > 0) {
    lines.push(
      "",
      `Other open findings, left for later rounds: ${others.map((f) => `\`${f.code}\``).join(", ")}`,
    );
  }

  lines.push("", "## Proposals and gate decisions", "");
  if (r.advisorNotes.length > 0) {
    lines.push(...r.advisorNotes.map((n) => `- _Advisor: ${n}_`), "");
  }
  for (const d of r.decisions) {
    lines.push(
      `- ${d.accepted ? "✅ accepted" : "❌ rejected"} (${d.mode}) **${d.proposal.title}** — ${d.proposal.rationale} _[${d.reason}]_`,
    );
  }

  const rows = reportRows(before.summary, after.summary).filter(
    (row) => Math.abs(row.after - row.before) > 1e-9,
  );
  lines.push("", "## What changed in the numbers", "");
  if (rows.length === 0) {
    lines.push("No metric changed.");
  } else {
    lines.push("| Metric | Before | After | |", "|---|---:|---:|:-:|");
    for (const row of rows) {
      lines.push(
        `| ${row.name} | ${pct(row.before)} | ${pct(row.after)} | ${arrow(row.before, row.after)} |`,
      );
    }
  }

  const changes = configDiff(before.config, after.config);
  const added = after.golden.length - before.golden.length;
  lines.push("", "## Configuration changes in this round", "");
  if (changes.length === 0 && added <= 0) {
    lines.push("None.");
  }
  lines.push(...changes);
  if (added > 0) {
    lines.push(`- golden set: +${added} synthetic dev cases (unreviewed, never in hold-out)`);
  }

  const was = new Set(before.findings.map((f) => f.code));
  const is = new Set(after.findings.map((f) => f.code));
  const solved = [...was].filter((c) => !is.has(c));
  const fresh = [...is].filter((c) => !was.has(c));
  lines.push("", "## Findings after the round", "");
  lines.push(`- Solved: ${solved.length > 0 ? solved.map((c) => `\`${c}\``).join(", ") : "none"}`);
  lines.push(`- New: ${fresh.length > 0 ? fresh.map((c) => `\`${c}\``).join(", ") : "none"}`);
  lines.push(`- Still open: ${after.findings.length}`);
  return `${lines.join("\n")}\n`;
}
