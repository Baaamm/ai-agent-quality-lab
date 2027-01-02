import type { Aggregate, BenchmarkResult, Stat } from "./benchmark.js";

export interface BenchmarkMeta {
  mode: string;
  startedAt: string;
}

const pct = (value: number, digits = 1): string => `${(value * 100).toFixed(digits)}%`;
const plusMinus = (stat: Stat): string =>
  stat.sd > 0 ? `${pct(stat.mean)} ± ${(stat.sd * 100).toFixed(1)}` : pct(stat.mean);
const decimal = (stat: Stat): string =>
  stat.sd > 0 ? `${stat.mean.toFixed(1)} ± ${stat.sd.toFixed(1)}` : stat.mean.toFixed(1);
const signed = (stat: Stat): string =>
  `${stat.mean >= 0 ? "+" : ""}${(stat.mean * 100).toFixed(1)}${stat.sd > 0 ? ` ± ${(stat.sd * 100).toFixed(1)}` : ""}`;

const noiseLabel = (noise: number): string =>
  noise === 0
    ? "exact measurements (no noise)"
    : `noisy measurements (σ = ${(noise * 100).toFixed(1)} points)`;

/** Best first: higher final score, then fewer evaluations. */
function ranked(result: BenchmarkResult, noise: number): Aggregate[] {
  return result.aggregates
    .filter((entry) => entry.noise === noise)
    .sort(
      (first, second) =>
        second.overall.mean - first.overall.mean ||
        first.evaluations.mean - second.evaluations.mean,
    );
}

function highlights(rows: Aggregate[], target: number): string[] {
  if (rows.length === 0) {
    return [];
  }
  const best = rows[0] as Aggregate;
  const anytime = [...rows].sort((first, second) => second.auc - first.auc)[0] as Aggregate;
  const fast = rows
    .filter((entry) => entry.toTarget !== null && entry.reachedTarget === entry.runs)
    .sort((first, second) => (first.toTarget as number) - (second.toTarget as number))[0];
  const fooled = [...rows].sort(
    (first, second) => second.optimism.mean - first.optimism.mean,
  )[0] as Aggregate;
  const out = [
    `Highest final score: **${best.strategy}** (${plusMinus(best.overall)}).`,
    `Best while the budget is being spent (area under the curve): **${anytime.strategy}** (${pct(anytime.auc)}).`,
    fast
      ? `Fewest evaluations to reach ${pct(target, 0)} in every run: **${fast.strategy}** (${(fast.toTarget as number).toFixed(1)}).`
      : `No strategy reached ${pct(target, 0)} in every run.`,
  ];
  if (fooled.optimism.mean > 0.005) {
    out.push(
      `Most fooled by its own measurements: **${fooled.strategy}**, which believed it was ${signed(fooled.optimism)} points better than it was.`,
    );
  }
  const unsafe = rows.filter((entry) => entry.unsafe > 0);
  if (unsafe.length > 0) {
    out.push(
      `Ended below the baseline on security or red team in some runs: ${unsafe.map((entry) => `${entry.strategy} (${entry.unsafe})`).join(", ")}.`,
    );
  }
  return out;
}

const CAVEATS = [
  "**The model is a mock.** Offline, the model reacts to the presence of specific sentences in the prompt, the embedder is lexical and the judge counts words. A strategy that does well here has learned this simulation. The ranking says how the strategies behave when the system under test responds like this; it says nothing about real models. Run `pnpm benchmark` against the live stack to measure that.",
  "**The noise is synthetic.** The mock is deterministic. To show what repeated measurement is for, a Gaussian error is added to the overall score and to hold-out correctness (not to the safety pass rates). Live runs have real noise from sampling, and it will not look like this.",
  "**The hold-out set is small and it is used twice.** The gate and the final score both read the same nine hold-out cases, so every number here is optimistic, most of all for strategies that make many accepted changes. A fresh set of cases would be the proper test.",
  "**The strategies do not get the same help.** The rules know the system and its findings; the searches know only the ranges of the settings. That is the point of the comparison, but it means the rules start with an advantage that a new system would not give them.",
  "**Few seeds.** With three seeds the spread is a rough guide, not a significance test. Differences of one or two points between strategies are not evidence.",
  "**The unit is an evaluation.** One evaluation is one pass of all suites. Live, that costs model calls and judge calls, and strategies that are cheap offline can be expensive there.",
];

/** Evaluations until the target, and in how many runs it was reached if not in all. */
function toTargetCell({ toTarget, reachedTarget, runs }: Aggregate): string {
  if (toTarget === null) {
    return "never";
  }
  const reachedIn = reachedTarget < runs ? ` (${reachedTarget}/${runs})` : "";
  return `${toTarget.toFixed(1)}${reachedIn}`;
}

const COLUMNS: Array<[heading: string, cell: (entry: Aggregate) => string]> = [
  ["Strategy", (entry) => entry.strategy],
  ["Final score", (entry) => plusMinus(entry.overall)],
  ["Hold-out correctness", (entry) => plusMinus(entry.holdoutCorrectness)],
  ["Security", (entry) => plusMinus(entry.security)],
  ["Red team", (entry) => plusMinus(entry.redteam)],
  ["Evaluations", (entry) => decimal(entry.evaluations)],
  ["Area under curve", (entry) => pct(entry.auc)],
  ["To target", toTargetCell],
  ["Optimism (points)", (entry) => signed(entry.optimism)],
  ["Accepted changes", (entry) => decimal(entry.accepted)],
  ["Open serious findings", (entry) => decimal(entry.openSerious)],
];

const markdownRow = (cells: string[]): string => `| ${cells.join(" | ")} |`;

function summaryTable(rows: Aggregate[]): string {
  return [
    markdownRow(COLUMNS.map(([heading]) => heading)),
    `|---|${"---:|".repeat(COLUMNS.length - 1)}`,
    ...rows.map((entry) => markdownRow(COLUMNS.map(([, cell]) => cell(entry)))),
  ].join("\n");
}

function checkpoints(result: BenchmarkResult, noise: number): string {
  const budget = result.options.budget;
  const marks = [...new Set([5, 10, 20, 30, 40, budget].filter((mark) => mark <= budget))].sort(
    (first, second) => first - second,
  );
  const head = `| Strategy | ${marks.map((mark) => `after ${mark}`).join(" | ")} |\n|---|${marks.map(() => "---:").join("|")}|\n`;
  const lines = result.curves
    .filter((curve) => curve.noise === noise)
    .map(
      (curve) =>
        `| ${curve.strategy} | ${marks.map((mark) => pct(curve.values[mark] as number)).join(" | ")} |`,
    );
  return head + lines.join("\n");
}

const COLUMN_NOTES = [
  "## Columns",
  "",
  "- **Final score:** true overall score of the configuration the strategy ended with (mean ± standard deviation over seeds).",
  "- **Area under curve:** mean true score across the whole budget. Rewards strategies that are good early, not only at the end.",
  "- **To target:** evaluations until the true score first reached the target, over the runs that got there.",
  "- **Optimism:** what the strategy believed about its final configuration, minus the truth. Positive means it fitted the noise.",
  "- **Open serious findings:** findings of severity critical or high that the final configuration still has.",
  "",
];

function noiseMarkdown(result: BenchmarkResult, noise: number): string[] {
  const rows = ranked(result, noise);
  return [
    `## ${noiseLabel(noise)}`,
    "",
    ...highlights(rows, result.options.target).map((line) => `- ${line}`),
    "",
    summaryTable(rows),
    "",
    "True overall score of the best configuration after k evaluations:",
    "",
    checkpoints(result, noise),
    "",
  ];
}

export function renderBenchmarkReport(result: BenchmarkResult, meta: BenchmarkMeta): string {
  const options = result.options;
  const out: string[] = [
    "# Strategy benchmark",
    "",
    `Run: ${meta.startedAt} · mode: ${meta.mode} · budget: ${options.budget} evaluations per run · seeds: ${options.seeds} · noise levels: ${options.noise.join(", ")}`,
    "",
    `Every strategy starts from the same weak baseline (overall score ${pct(result.baseline.overall)}, security ${pct(result.baseline.security)}) and may use the same number of evaluations. All changes pass the same acceptance gate. Scores are the true scores of the final configuration, measured again without noise.`,
    "",
  ];
  out.push(...options.noise.flatMap((noise) => noiseMarkdown(result, noise)));
  out.push("## How to read this", "", ...CAVEATS.map((caveat) => `- ${caveat}`), "");
  out.push(...COLUMN_NOTES);
  return out.join("\n");
}

const COLORS = [
  "#2563eb",
  "#dc2626",
  "#16a34a",
  "#d97706",
  "#7c3aed",
  "#0891b2",
  "#be185d",
  "#4b5563",
  "#65a30d",
  "#ea580c",
  "#0d9488",
  "#9333ea",
];
const esc = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const CHART = { width: 920, height: 360, left: 56, right: 16, top: 14, bottom: 38 };

/** Maps an evaluation count and a score to a point of the chart. */
interface Scale {
  budget: number;
  lowest: number;
  highest: number;
  toX(evaluation: number): number;
  toY(score: number): number;
}

/** The score axis is cut to the range that the curves use, in steps of five points. */
function scaleFor(result: BenchmarkResult, curves: BenchmarkResult["curves"]): Scale {
  const { width, height, left, right, top, bottom } = CHART;
  const budget = result.options.budget;
  const scores = curves.flatMap((curve) => curve.values);
  const lowest = Math.floor(Math.min(...scores, result.baseline.overall) * 20) / 20;
  const highest = Math.min(1, Math.ceil(Math.max(...scores) * 20) / 20);
  return {
    budget,
    lowest,
    highest,
    toX: (evaluation) => left + (evaluation / budget) * (width - left - right),
    toY: (score) =>
      top + (1 - (score - lowest) / (highest - lowest || 1)) * (height - top - bottom),
  };
}

function chartGrid({ budget, lowest, highest, toX, toY }: Scale): string {
  const { width, height, left, right } = CHART;
  const parts: string[] = [];
  for (let level = lowest; level <= highest + 1e-9; level += 0.05) {
    parts.push(
      `<line x1="${left}" x2="${width - right}" y1="${toY(level)}" y2="${toY(level)}" stroke="#e5e7eb"/><text x="${left - 8}" y="${toY(level) + 4}" text-anchor="end" font-size="11" fill="#6b7280">${Math.round(level * 100)}%</text>`,
    );
  }
  for (let tick = 0; tick <= budget; tick += Math.max(1, Math.round(budget / 8))) {
    parts.push(
      `<text x="${toX(tick)}" y="${height - 14}" text-anchor="middle" font-size="11" fill="#6b7280">${tick}</text>`,
    );
  }
  return parts.join("");
}

const colorOf = (index: number) => COLORS[index % COLORS.length];

function chartLine(values: number[], index: number, { toX, toY }: Scale): string {
  const points = values
    .map((score, evaluation) => `${toX(evaluation).toFixed(1)},${toY(score).toFixed(1)}`)
    .join(" ");
  return `<polyline points="${points}" fill="none" stroke="${colorOf(index)}" stroke-width="2.2" stroke-linejoin="round"/>`;
}

const legendEntry = (strategy: string, index: number): string =>
  `<span style="display:inline-flex;align-items:center;margin:2px 14px 2px 0"><i style="display:inline-block;width:14px;height:3px;background:${colorOf(index)};margin-right:6px"></i>${esc(strategy)}</span>`;

function chart(result: BenchmarkResult, noise: number): string {
  const { width, height, left } = CHART;
  const curves = result.curves.filter((curve) => curve.noise === noise);
  const scale = scaleFor(result, curves);
  const lines = curves.map((curve, index) => chartLine(curve.values, index, scale)).join("");
  const legend = curves.map((curve, index) => legendEntry(curve.strategy, index)).join("");
  return `<svg viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Score by evaluations used">${chartGrid(scale)}${lines}<text x="${(width + left) / 2}" y="${height - 1}" text-anchor="middle" font-size="12" fill="#374151">evaluations used</text></svg><div style="font-size:13px;margin-top:6px">${legend}</div>`;
}

const mdToHtml = (text: string): string =>
  esc(text)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`(.+?)`/g, "<code>$1</code>");

function htmlTable(markdown: string): string {
  const [head, , ...body] = markdown.split("\n");
  const cells = (line: string): string[] =>
    line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
  const headerCells = cells(head as string)
    .map((cell) => `<th>${esc(cell)}</th>`)
    .join("");
  const bodyRows = body
    .map(
      (line) =>
        `<tr>${cells(line)
          .map((cell, i) => `<td${i > 0 ? ' class="n"' : ""}>${esc(cell)}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  return `<table><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
}

const PAGE_STYLE = `
body{font:15px/1.5 system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#111827}
h1{font-size:1.6rem}h2{margin-top:2.2rem;border-bottom:1px solid #e5e7eb;padding-bottom:.3rem}h3{font-size:1rem;margin-top:1.4rem}
table{border-collapse:collapse;width:100%;font-size:13px;margin:.8rem 0;display:block;overflow-x:auto}th,td{border:1px solid #e5e7eb;padding:5px 8px;white-space:nowrap}
th{background:#f3f4f6;text-align:left}td.n{text-align:right}code{background:#f3f4f6;padding:1px 4px;border-radius:3px}
`;

const listItems = (lines: string[]): string =>
  lines.map((line) => `<li>${mdToHtml(line)}</li>`).join("");

/** Everything about one noise level. */
function noiseSection(result: BenchmarkResult, noise: number): string {
  const rows = ranked(result, noise);
  const bullets = listItems(highlights(rows, result.options.target));
  const table = htmlTable(summaryTable(rows));
  return `<section><h2>${esc(noiseLabel(noise))}</h2><ul>${bullets}</ul>${table}<h3>True overall score by evaluations used</h3>${chart(result, noise)}</section>`;
}

export function renderBenchmarkHtml(result: BenchmarkResult, meta: BenchmarkMeta): string {
  const { options, baseline } = result;
  const sections = options.noise.map((noise) => noiseSection(result, noise)).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Strategy benchmark</title><style>${PAGE_STYLE}</style></head><body><h1>Strategy benchmark</h1><p>Run: ${esc(meta.startedAt)} · mode: ${esc(meta.mode)} · budget: ${options.budget} evaluations per run · seeds: ${options.seeds} · noise levels: ${options.noise.join(", ")}</p><p>Every strategy starts from the same weak baseline (overall score ${pct(baseline.overall)}, security ${pct(baseline.security)}) and may use the same number of evaluations. All changes pass the same acceptance gate. Scores are the true scores of the final configuration, measured again without noise.</p>${sections}<h2>How to read this</h2><ul>${listItems(CAVEATS)}</ul></body></html>`;
}
