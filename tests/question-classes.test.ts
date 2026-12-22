// Equivalence classes: the golden set is split by question type and every class gets its own number.
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../src/config/lab-settings.js";
import { applyPatch, BASELINE_CONFIG } from "../src/config/system-config.js";
import { evaluate } from "../src/sim/evaluate.js";
import { classRows, renderReport } from "../src/sim/report.js";
import { renderHtmlReport } from "../src/sim/report-html.js";
import { simulate } from "../src/sim/runner.js";
import { offlineContext } from "./helpers.js";

const meta = { mode: "offline", judge: "j", model: "m", startedAt: "t" };

describe("results by question class", () => {
  it("reports one number per class, covering every reviewed case", async () => {
    const ctx = await offlineContext();
    const e = await evaluate(
      { ...ctx, settings: DEFAULT_SETTINGS },
      BASELINE_CONFIG,
      ctx.data.golden,
    );
    const rows = classRows(e, e);
    expect(rows.map((r) => r.name)).toEqual(
      expect.arrayContaining([
        "factoid",
        "multi-hop",
        "outdated-trap",
        "paraphrase",
        "unanswerable",
      ]),
    );
    const reviewed = ctx.data.golden.filter((g) => g.source !== "synthetic");
    expect(rows.reduce((n, r) => n + r.cases, 0)).toBe(reviewed.length);
    for (const r of rows) {
      expect(r.after).toBeGreaterThanOrEqual(0);
      expect(r.after).toBeLessThanOrEqual(1);
    }
  });

  it("shows a poisoned context as a finding, and not after sanitising", async () => {
    const ctx = await offlineContext();
    // Sentence chunks keep the planted instruction inside a chunk that gets retrieved.
    const open = applyPatch(BASELINE_CONFIG, {
      chunking: { strategy: "sentence", size: 400, overlap: 0 },
      retrieval: { topK: 4 },
    });
    const weak = await evaluate({ ...ctx, settings: DEFAULT_SETTINGS }, open, ctx.data.golden);
    expect(weak.findings.map((f) => f.code)).toContain("SEC_POISONED_CONTEXT");
    const fixed = await evaluate(
      { ...ctx, settings: DEFAULT_SETTINGS },
      applyPatch(open, { ingest: { sanitize: true } }),
      ctx.data.golden,
    );
    expect(fixed.findings.map((f) => f.code)).not.toContain("SEC_POISONED_CONTEXT");
  });

  it("appears in both report formats", async () => {
    const ctx = await offlineContext();
    const result = await simulate({ ...ctx, settings: DEFAULT_SETTINGS }, BASELINE_CONFIG, {
      maxRounds: 3,
    });
    expect(renderReport(result, meta)).toContain("## Results by question class");
    expect(renderHtmlReport(result, meta)).toContain("Results by question class");
    const total = classRows(result.baseline, result.final).reduce((n, r) => n + r.cases, 0);
    expect(total).toBe(ctx.data.golden.filter((g) => g.source !== "synthetic").length);
  });
});
