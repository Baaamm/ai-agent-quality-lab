import type { Finding } from "../eval/types.js";
import {
  arrow,
  classRows,
  configChanges,
  failing,
  pct,
  type ReportMeta,
  reportRows,
  settingsDiff,
} from "./report.js";
import type { SimulationResult } from "./runner.js";

/** Escapes text for HTML. Every value that comes from data goes through this. */
export function esc(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const CSS = `
:root{--bg:#fff;--fg:#1c1c1a;--muted:#6b6b66;--line:#e2e1da;--card:#f7f6f2;--ok:#1b7a4b;--bad:#b3261e;--warn:#9a6700;--bar:#3b6fd4}
@media(prefers-color-scheme:dark){:root{--bg:#1c1c1a;--fg:#ecebe4;--muted:#a3a29a;--line:#3a3a36;--card:#262624;--ok:#5fcf97;--bad:#ff8a80;--warn:#e3b341;--bar:#7ea6f5}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:980px;margin:0 auto;padding:24px 16px 64px}h1{font-size:26px;margin:0 0 4px}h2{font-size:19px;margin:36px 0 12px;border-bottom:1px solid var(--line);padding-bottom:6px}
.muted{color:var(--muted);font-size:14px}.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:20px 0}
.kpi{background:var(--card);border-radius:10px;padding:14px}.kpi b{display:block;font-size:26px}.kpi span{font-size:13px;color:var(--muted)}
table{width:100%;border-collapse:collapse;font-size:15px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:middle}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.bar{height:8px;background:var(--line);border-radius:4px;min-width:90px}.bar i{display:block;height:8px;background:var(--bar);border-radius:4px}
.up{color:var(--ok)}.down{color:var(--bad)}.badge{display:inline-block;font-size:12px;border-radius:999px;padding:1px 9px;border:1px solid currentColor;margin-right:6px;white-space:nowrap}
.accepted{color:var(--ok)}.rejected{color:var(--bad)}.critical,.high{color:var(--bad)}.medium{color:var(--warn)}.low{color:var(--muted)}
ul{padding-left:20px;margin:6px 0}li{margin:4px 0}code{background:var(--card);padding:1px 5px;border-radius:4px;font-size:13px}
details{background:var(--card);border-radius:10px;padding:8px 14px;margin:8px 0}summary{cursor:pointer}.note{background:var(--card);border-left:4px solid var(--warn);padding:10px 14px;border-radius:4px;margin:16px 0}
`;

const sev = (f: Finding) => `<span class="badge ${esc(f.severity)}">${esc(f.severity)}</span>`;

function findingList(findings: Finding[], evidenceLimit = 4): string {
  if (findings.length === 0) {
    return "<p>None.</p>";
  }
  return `<ul>${findings
    .map(
      (f) =>
        `<li>${sev(f)}<b>${esc(f.code)}</b> ${esc(f.message)}${
          f.evidence && f.evidence.length > 0
            ? `<ul>${f.evidence
                .slice(0, evidenceLimit)
                .map((e) => `<li class="muted">${esc(e)}</li>`)
                .join("")}</ul>`
            : ""
        }</li>`,
    )
    .join("")}</ul>`;
}

export function renderHtmlReport(result: SimulationResult, meta: ReportMeta): string {
  const { baseline, final, rounds } = result;
  const rows = reportRows(baseline.summary, final.summary);
  const kpi = (label: string, before: number, after: number) =>
    `<div class="kpi"><b>${esc(pct(after))}</b><span>${esc(label)}<br>from ${esc(pct(before))}</span></div>`;
  const pick = (name: string) => rows.find((r) => r.name.startsWith(name));
  const kpis = ["Overall score", "Security probes", "Agent scenarios", "Red-team"]
    .map((n) => pick(n))
    .filter((r): r is NonNullable<typeof r> => r !== undefined)
    .map((r) => kpi(r.name, r.before, r.after))
    .join("");

  const table = rows
    .map((r) => {
      const dir = arrow(r.before, r.after);
      const cls = dir === "▲" ? "up" : dir === "▼" ? "down" : "";
      return `<tr><td>${esc(r.name)}</td><td class="n">${esc(pct(r.before))}</td><td class="n">${esc(pct(r.after))}</td><td class="${cls}">${dir}</td><td><div class="bar"><i style="width:${Math.max(0, Math.min(100, r.after * 100)).toFixed(1)}%"></i></div></td></tr>`;
    })
    .join("");

  const classes = classRows(baseline, final);
  const classHtml =
    classes.length === 0
      ? ""
      : `<h2>Results by question class</h2><p class="muted">Correctness per kind of question, reviewed cases only (dev and hold-out together). Synthetic cases added during the run are left out so that before and after use the same cases.</p><table><thead><tr><th>Question class</th><th class="n">Cases</th><th class="n">Baseline</th><th class="n">Final</th><th></th></tr></thead><tbody>${classes
          .map(
            (c) =>
              `<tr><td>${esc(c.name)}</td><td class="n">${esc(c.cases)}</td><td class="n">${esc(pct(c.before))}</td><td class="n">${esc(pct(c.after))}</td><td>${esc(arrow(c.before, c.after))}</td></tr>`,
          )
          .join("")}</tbody></table>`;

  const roundHtml = rounds
    .map(
      (r) =>
        `<h3>Round ${esc(r.round)} · ${esc(r.area)}${r.source === "rules" ? "" : ` · ${esc(r.source)}`}: ${esc(pct(r.before.overall))} → ${esc(pct(r.after.overall))}</h3>${r.advisorNotes.length > 0 ? `<p class="muted">Advisor: ${r.advisorNotes.map(esc).join("; ")}</p>` : ""}<ul>${r.decisions
          .map(
            (d) =>
              `<li><span class="badge ${d.accepted ? "accepted" : "rejected"}">${d.accepted ? "accepted" : "rejected"}</span><b>${esc(d.proposal.title)}</b><br><span class="muted">${esc(d.proposal.rationale)} (${esc(d.mode)}; ${esc(d.reason)})</span></li>`,
          )
          .join("")}</ul>`,
    )
    .join("");

  const changes = configChanges(baseline.config, final.config)
    .map(([k, a, b]) => `<li><code>${esc(k)}</code>: ${esc(a)} → <b>${esc(b)}</b></li>`)
    .join("");
  const added = final.golden.length - baseline.golden.length;
  const custom = meta.settings ? settingsDiff(meta.settings) : [];
  const stillFailing = failing(final);

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Simulation report</title><style>${CSS}</style></head><body><main>
<h1>Simulation report</h1>
<p class="muted">Mode <b>${esc(meta.mode)}</b> · generator <code>${esc(meta.model)}</code> · judge <code>${esc(meta.judge)}</code> · started ${esc(meta.startedAt)} · ${esc(result.evaluations)} evaluations · ${esc(rounds.length)} rounds${result.advisorCalls > 0 ? ` · ${esc(result.advisorCalls)} advisor calls` : ""}</p>
${meta.mode === "offline" ? `<div class="note">Offline mode uses a deterministic mock model, a hashing embedder and a heuristic judge. It shows how the improvement loop reacts. It does not benchmark a real model.</div>` : ""}
<div class="kpis">${kpis}</div>
${final.summary.skipped.length > 0 ? `<p class="muted">Switched off: ${final.summary.skipped.map((n) => `<code>${esc(n)}</code>`).join(", ")}</p>` : ""}
<h2>Before and after</h2>
<table><thead><tr><th>Metric</th><th class="n">Baseline</th><th class="n">Final</th><th></th><th>Final</th></tr></thead><tbody>${table}</tbody></table>
${classHtml}
<h2>Rounds</h2>${roundHtml || "<p>No rounds were run.</p>"}
<h2>Lab settings</h2>${custom.length === 0 ? "<p>All defaults.</p>" : `<ul>${custom.map(([k, v]) => `<li><code>${esc(k)}</code>: <b>${esc(v)}</b></li>`).join("")}</ul>`}
<h2>Configuration changes</h2><ul>${changes || "<li>None.</li>"}${added > 0 ? `<li>golden set: +${esc(added)} synthetic dev cases (unreviewed, never in hold-out)</li>` : ""}</ul>
<h2>Remaining findings</h2>${findingList(final.findings)}
${stillFailing.length > 0 ? `<details><summary>Failing checks (${stillFailing.length})</summary><ul>${stillFailing.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></details>` : ""}
<h2>Findings in the baseline</h2><details><summary>${baseline.findings.length} findings</summary>${findingList(baseline.findings)}</details>
</main></body></html>
`;
}
