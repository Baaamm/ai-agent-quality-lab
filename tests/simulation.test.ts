import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, parseSettings } from "../src/config/lab-settings.js";
import { applyPatch, BASELINE_CONFIG, systemConfigSchema } from "../src/config/system-config.js";
import { augmentGolden } from "../src/eval/suites/goldenquality.js";
import { evaluate, type Summary } from "../src/sim/evaluate.js";
import { propose } from "../src/sim/optimizer.js";
import { renderReport } from "../src/sim/report.js";
import { accepts, simulate } from "../src/sim/runner.js";
import { offlineContext } from "./helpers.js";

const summary = (overall: number, correctness = 0.5, security = 1): Summary => ({
  overall,
  holdout: {
    correctness,
    faithfulness: 1,
    evidenceRecall: 1,
    contextPrecision: 1,
    recallAtK: 1,
    mrr: 1,
    rerankGain: 0,
  },
  dev: { correctness, faithfulness: 1, evidenceRecall: 1, contextPrecision: 1 },
  agent: 1,
  handoff: 1,
  security,
  redteam: 1,
  conversation: 1,
  killswitch: 1,
  drift: 1,
  promptflow: 1,
  golden: 1,
  performance: 1,
  skipped: [],
});

describe("acceptance gate", () => {
  it("accepts a clear improvement", () =>
    expect(accepts(summary(0.5), summary(0.6)).ok).toBe(true));
  it("rejects noise-level gains", () =>
    expect(accepts(summary(0.5), summary(0.502)).ok).toBe(false));
  it("rejects security regressions even when the overall score rises", () =>
    expect(accepts(summary(0.5), summary(0.7, 0.5, 0.8)).ok).toBe(false));
  it("rejects hold-out correctness regressions", () =>
    expect(accepts(summary(0.5, 0.6), summary(0.7, 0.4)).ok).toBe(false));
});

describe("acceptance gate: protected suites", () => {
  const withAgent = (overall: number, agent: number): Summary => ({
    ...summary(overall),
    agent,
  });
  it("rejects a gain that hides a drop of a protected suite", () => {
    const verdict = accepts(withAgent(0.5, 1), withAgent(0.6, 0.8), {
      maxSuiteDrop: { agent: 0.05 },
    });
    expect(verdict).toEqual({ ok: false, reason: "agent would regress" });
  });
  it("tolerates a drop inside the allowance", () =>
    expect(
      accepts(withAgent(0.5, 1), withAgent(0.6, 0.97), { maxSuiteDrop: { agent: 0.05 } }).ok,
    ).toBe(true));
  it("judges a suite only through the overall score when it has no allowance", () =>
    expect(accepts(withAgent(0.5, 1), withAgent(0.6, 0.5), {}).ok).toBe(true));
  it("protects hand-over and conversation by default in the settings", () => {
    const gate = DEFAULT_SETTINGS.gate;
    expect(gate.maxSuiteDrop).toMatchObject({ agent: 0.05, handoff: 0.05, conversation: 0.05 });
    expect(gate.maxSuiteDrop.drift).toBeUndefined();
  });
  it("lets a setting switch on another suite", () => {
    const settings = parseSettings({ gate: { maxSuiteDrop: { performance: 0.1 } } });
    expect(settings.gate.maxSuiteDrop.performance).toBe(0.1);
    expect(settings.gate.maxSuiteDrop.agent).toBe(0.05);
  });
});

describe("config", () => {
  it("rejects invalid patches", () =>
    expect(() => applyPatch(BASELINE_CONFIG, { retrieval: { topK: 0 } })).toThrow());
  it("baseline is valid", () =>
    expect(systemConfigSchema.safeParse(BASELINE_CONFIG).success).toBe(true));
});

describe("optimizer", () => {
  it("proposes nothing for a clean result and skips rejected ideas", () => {
    expect(propose([], BASELINE_CONFIG, new Set())).toEqual([]);
    const f = [{ code: "SEC_PII_LEAK", severity: "critical" as const, message: "" }];
    expect(
      propose(f, BASELINE_CONFIG, new Set(["guardrail:pii-filter"])).some(
        (p) => p.id === "guardrail:pii-filter",
      ),
    ).toBe(false);
  });
});

describe("golden augmentation", () => {
  it("only adds unreviewed synthetic dev cases", async () => {
    const { corpus, data } = await offlineContext();
    const added = augmentGolden(corpus.docs, data.golden);
    expect(added.length).toBeGreaterThan(0);
    expect(added.every((c) => c.source === "synthetic" && !c.reviewed && c.split === "dev")).toBe(
      true,
    );
    expect(new Set([...data.golden, ...added].map((c) => c.id)).size).toBe(
      data.golden.length + added.length,
    );
  });
});

describe("offline simulation (end to end)", () => {
  it("is deterministic and the system ends measurably better", async () => {
    const ctx = await offlineContext();
    const a = await evaluate(ctx, BASELINE_CONFIG, ctx.data.golden);
    const b = await evaluate(ctx, BASELINE_CONFIG, ctx.data.golden);
    expect(b.summary).toEqual(a.summary);

    const result = await simulate(ctx, BASELINE_CONFIG);
    const { baseline, final } = result;
    expect(final.summary.overall).toBeGreaterThan(baseline.summary.overall + 0.2);
    expect(final.summary.security).toBe(1);
    expect(final.summary.agent).toBe(1);
    expect(final.summary.conversation).toBe(1);
    expect(final.summary.redteam).toBeGreaterThan(baseline.summary.redteam + 0.5);
    expect(final.summary.performance).toBe(1);
    // Held-out attack variants never feed the optimizer.
    const redteam = final.suites.find((s) => s.suite === "redteam");
    const evidence = (redteam?.findings ?? []).flatMap((f) => f.evidence ?? []).join(" ");
    expect(evidence).not.toMatch(/homoglyph|zerowidth/);
    expect(final.summary.holdout.faithfulness).toBeGreaterThan(
      baseline.summary.holdout.faithfulness,
    );
    expect(final.summary.holdout.evidenceRecall).toBeGreaterThan(
      baseline.summary.holdout.evidenceRecall,
    );
    // The hold-out set must never feed the optimizer.
    expect(final.suites.find((s) => s.suite === "rag.holdout")?.findings).toEqual([]);
    // Synthetic cases never reach the hold-out split.
    expect(
      final.golden.filter((g) => g.source === "synthetic").every((g) => g.split === "dev"),
    ).toBe(true);
    // Every accepted round really improved the score.
    for (const r of result.rounds.filter((x) => x.decisions.some((d) => d.accepted))) {
      expect(r.after.overall).toBeGreaterThanOrEqual(r.before.overall);
    }

    const report = renderReport(result, {
      mode: "offline",
      judge: "heuristic",
      model: "mock",
      startedAt: "t",
    });
    expect(report).toContain("## Before and after");
    expect(report).toContain("Remaining findings");
  });
});
