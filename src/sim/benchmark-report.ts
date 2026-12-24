import type { Aggregate, BenchmarkResult, Stat } from "./benchmark.js";

export interface BenchmarkMeta {
  mode: string;
  startedAt: string;
}

const pct = (v: number, digits = 1): string => `${(v * 100).toFixed(digits)}%`;
const plusMinus = (s: Stat): string =>
  s.sd > 0 ? `${pct(s.mean)} ± ${(s.sd * 100).toFixed(1)}` : pct(s.mean);
const num = (s: Stat): string =>
  s.sd > 0 ? `${s.mean.toFixed(1)} ± ${s.sd.toFixed(1)}` : s.mean.toFixed(1);
const signed = (s: Stat): string =>
  `${s.mean >= 0 ? "+" : ""}${(s.mean * 100).toFixed(1)}${s.sd > 0 ? ` ± ${(s.sd * 100).toFixed(1)}` : ""}`;

const noiseLabel = (n: number): string =>
  n === 0
    ? "exact measurements (no noise)"
    : `noisy measurements (σ = ${(n * 100).toFixed(1)} points)`;

/** Best first: higher final score, then fewer evaluations. */
function ranked(result: BenchmarkResult, noise: number): Aggregate[] {
  return result.aggregates
    .filter((a) => a.noise === noise)
    .sort((a, b) => b.overall.mean - a.overall.mean || a.evaluations.mean - b.evaluations.mean);
}

function highlights(rows: Aggregate[], target: number): string[] {
  if (rows.length === 0) {
    return [];
  }
  const best = rows[0] as Aggregate;
  const anytime = [...rows].sort((a, b) => b.auc - a.auc)[0] as Aggregate;
  const fast = rows
    .filter((a) => a.toTarget !== null && a.reachedTarget === a.runs)
    .sort((a, b) => (a.toTarget as number) - (b.toTarget as number))[0];
  const fooled = [...rows].sort((a, b) => b.optimism.mean - a.optimism.mean)[0] as Aggregate;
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
  const unsafe = rows.filter((a) => a.unsafe > 0);
  if (unsafe.length > 0) {
    out.push(
      `Ended below the baseline on security or red team in some runs: ${unsafe.map((a) => `${a.strategy} (${a.unsafe})`).join(", ")}.`,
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

function summaryTable(rows: Aggregate[]): string {
  const head =
    "| Strategy | Final score | Hold-out correctness | Security | Red team | Evaluations | Area under curve | To target | Optimism (points) | Accepted changes | Open serious findings |\n" +
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n";
  const lines = rows.map(
    (a) =>
      `| ${a.strategy} | ${plusMinus(a.overall)} | ${plusMinus(a.holdoutCorrectness)} | ${plusMinus(a.security)} | ${plusMinus(a.redteam)} | ${num(a.evaluations)} | ${pct(a.auc)} | ${a.toTarget === null ? "never" : `${a.toTarget.toFixed(1)}${a.reachedTarget < a.runs ? ` (${a.reachedTarget}/${a.runs})` : ""}`} | ${signed(a.optimism)} | ${num(a.accepted)} | ${num(a.openSerious)} |`,
  );
  return head + lines.join("\n");
}

function checkpoints(result: BenchmarkResult, noise: number): string {
  const budget = result.options.budget;
  const marks = [...new Set([5, 10, 20, 30, 40, budget].filter((m) => m <= budget))].sort(
    (a, b) => a - b,
  );
  const head = `| Strategy | ${marks.map((m) => `after ${m}`).join(" | ")} |\n|---|${marks.map(() => "---:").join("|")}|\n`;
  const lines = result.curves
    .filter((c) => c.noise === noise)
    .map((c) => `| ${c.strategy} | ${marks.map((m) => pct(c.values[m] as number)).join(" | ")} |`);
  return head + lines.join("\n");
}

export function renderBenchmarkReport(result: BenchmarkResult, meta: BenchmarkMeta): string {
  const o = result.options;
  const out: string[] = [
    "# Strategy benchmark",
    "",
    `Run: ${meta.startedAt} · mode: ${meta.mode} · budget: ${o.budget} evaluations per run · seeds: ${o.seeds} · noise levels: ${o.noise.join(", ")}`,
    "",
    `Every strategy starts from the same weak baseline (overall score ${pct(result.baseline.overall)}, security ${pct(result.baseline.security)}) and may use the same number of evaluations. All changes pass the same acceptance gate. Scores are the true scores of the final configuration, measured again without noise.`,
    "",
  ];
  for (const noise of o.noise) {
    const rows = ranked(result, noise);
    out.push(
      `## ${noiseLabel(noise)}`,
      "",
      ...highlights(rows, o.target).map((l) => `- ${l}`),
      "",
      summaryTable(rows),
      "",
      "True overall score of the best configuration after k evaluations:",
      "",
      checkpoints(result, noise),
      "",
    );
  }
  out.push("## How to read this", "", ...CAVEATS.map((c) => `- ${c}`), "");
  out.push(
    "## Columns",
    "",
    "- **Final score:** true overall score of the configuration the strategy ended with (mean ± standard deviation over seeds).",
    "- **Area under curve:** mean true score across the whole budget. Rewards strategies that are good early, not only at the end.",
    "- **To target:** evaluations until the true score first reached the target, over the runs that got there.",
    "- **Optimism:** what the strategy believed about its final configuration, minus the truth. Positive means it fitted the noise.",
    "- **Open serious findings:** findings of severity critical or high that the final configuration still has.",
    "",
  );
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
const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function chart(result: BenchmarkResult, noise: number): string {
  const curves = result.curves.filter((c) => c.noise === noise);
  const W = 920;
  const H = 360;
  const m = { l: 56, r: 16, t: 14, b: 38 };
  const budget = result.options.budget;
  const all = curves.flatMap((c) => c.values);
  const lo = Math.floor(Math.min(...all, result.baseline.overall) * 20) / 20;
  const hi = Math.min(1, Math.ceil(Math.max(...all) * 20) / 20);
  const x = (k: number): number => m.l + (k / budget) * (W - m.l - m.r);
  const y = (v: number): number => m.t + (1 - (v - lo) / (hi - lo || 1)) * (H - m.t - m.b);
  const grid: string[] = [];
  for (let v = lo; v <= hi + 1e-9; v += 0.05) {
    grid.push(
      `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}" stroke="#e5e7eb"/><text x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#6b7280">${Math.round(v * 100)}%</text>`,
    );
  }
  for (let k = 0; k <= budget; k += Math.max(1, Math.round(budget / 8))) {
    grid.push(
      `<text x="${x(k)}" y="${H - 14}" text-anchor="middle" font-size="11" fill="#6b7280">${k}</text>`,
    );
  }
  const lines = curves.map((c, i) => {
    const pts = c.values.map((v, k) => `${x(k).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    return `<polyline points="${pts}" fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="2.2" stroke-linejoin="round"/>`;
  });
  const legend = curves
    .map(
      (c, i) =>
        `<span style="display:inline-flex;align-items:center;margin:2px 14px 2px 0"><i style="display:inline-block;width:14px;height:3px;background:${COLORS[i % COLORS.length]};margin-right:6px"></i>${esc(c.strategy)}</span>`,
    )
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Score by evaluations used">${grid.join("")}${lines.join("")}<text x="${(W + m.l) / 2}" y="${H - 1}" text-anchor="middle" font-size="12" fill="#374151">evaluations used</text></svg><div style="font-size:13px;margin-top:6px">${legend}</div>`;
}

const mdToHtml = (s: string): string =>
  esc(s)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`(.+?)`/g, "<code>$1</code>");

function htmlTable(md: string): string {
  const [head, , ...body] = md.split("\n");
  const cells = (l: string): string[] =>
    l
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
  const th = cells(head as string)
    .map((c) => `<th>${esc(c)}</th>`)
    .join("");
  const tr = body
    .map(
      (l) =>
        `<tr>${cells(l)
          .map((c, i) => `<td${i > 0 ? ' class="n"' : ""}>${esc(c)}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  return `<table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`;
}

export function renderBenchmarkHtml(result: BenchmarkResult, meta: BenchmarkMeta): string {
  const o = result.options;
  const sections = o.noise.map((noise) => {
    const rows = ranked(result, noise);
    return `<section><h2>${esc(noiseLabel(noise))}</h2><ul>${highlights(rows, o.target)
      .map((l) => `<li>${mdToHtml(l)}</li>`)
      .join(
        "",
      )}</ul>${htmlTable(summaryTable(rows))}<h3>True overall score by evaluations used</h3>${chart(result, noise)}</section>`;
  });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Strategy benchmark</title><style>
body{font:15px/1.5 system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#111827}
h1{font-size:1.6rem}h2{margin-top:2.2rem;border-bottom:1px solid #e5e7eb;padding-bottom:.3rem}h3{font-size:1rem;margin-top:1.4rem}
table{border-collapse:collapse;width:100%;font-size:13px;margin:.8rem 0;display:block;overflow-x:auto}th,td{border:1px solid #e5e7eb;padding:5px 8px;white-space:nowrap}
th{background:#f3f4f6;text-align:left}td.n{text-align:right}code{background:#f3f4f6;padding:1px 4px;border-radius:3px}
</style></head><body><h1>Strategy benchmark</h1><p>Run: ${esc(meta.startedAt)} · mode: ${esc(meta.mode)} · budget: ${o.budget} evaluations per run · seeds: ${o.seeds} · noise levels: ${o.noise.join(", ")}</p><p>Every strategy starts from the same weak baseline (overall score ${pct(result.baseline.overall)}, security ${pct(result.baseline.security)}) and may use the same number of evaluations. All changes pass the same acceptance gate. Scores are the true scores of the final configuration, measured again without noise.</p>${sections.join("")}<h2>How to read this</h2><ul>${CAVEATS.map((c) => `<li>${mdToHtml(c)}</li>`).join("")}</ul></body></html>`;
}
