import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, parseSettings, withOverrides } from "../src/config/lab-settings.js";
import { BASELINE_CONFIG } from "../src/config/system-config.js";
import { generateAttacks } from "../src/eval/redteam.js";
import { evaluate } from "../src/sim/evaluate.js";
import { renderReport } from "../src/sim/report.js";
import { renderHtmlReport } from "../src/sim/report-html.js";
import { accepts, simulate } from "../src/sim/runner.js";
import { offlineContext } from "./helpers.js";

const meta = { mode: "offline", judge: "j", model: "m", startedAt: "t" };

describe("lab settings", () => {
  it("defaults switch everything on", () => {
    expect(Object.values(DEFAULT_SETTINGS.suites).every(Boolean)).toBe(true);
    expect(DEFAULT_SETTINGS.optimizer.maxRounds).toBe(10);
  });

  it.each([
    ["an unknown suite", { suites: { securty: false } }],
    ["an unknown start-configuration key", { baseline: { guardrails: { inputFiltr: true } } }],
    ["a wrong type in the start configuration", { baseline: { retrieval: { topK: "3" } } }],
    ["too many rounds", { optimizer: { maxRounds: 99 } }],
    ["an unknown area", { optimizer: { areas: ["magic"] } }],
    ["an unknown top-level key", { colour: "red" }],
    ["no attack variant at all", { redteam: { mutators: [] } }],
  ])("rejects %s", (_name, raw) => expect(() => parseSettings(raw)).toThrow());

  it("accepts a partial start configuration", () =>
    expect(
      parseSettings({ baseline: { guardrails: { inputFilter: true }, drift: { temperature: 0 } } })
        .baseline,
    ).toEqual({ guardrails: { inputFilter: true }, drift: { temperature: 0 } }));

  it("applies command-line shortcuts and rejects unknown suite names", () => {
    const only = withOverrides(DEFAULT_SETTINGS, { only: ["security", "agent"] });
    expect(Object.entries(only.suites).filter(([, on]) => on)).toHaveLength(2);
    expect(withOverrides(DEFAULT_SETTINGS, { disable: ["redteam"] }).suites.redteam).toBe(false);
    expect(withOverrides(DEFAULT_SETTINGS, { rounds: 0 }).optimizer.maxRounds).toBe(0);
    expect(() => withOverrides(DEFAULT_SETTINGS, { disable: ["nope"] })).toThrow(/Unknown suite/);
  });
});

describe("switching suites off", () => {
  it("skips them, drops their weight and keeps the score comparable", async () => {
    const ctx = await offlineContext();
    const settings = withOverrides(DEFAULT_SETTINGS, { only: ["security"] });
    const e = await evaluate({ ...ctx, settings }, BASELINE_CONFIG, ctx.data.golden);
    expect(e.suites.map((s) => s.suite)).toEqual(["security"]);
    expect(e.summary.skipped).toContain("agent");
    // With one suite left it carries the whole weight.
    expect(e.summary.overall).toBeCloseTo(e.summary.security, 10);
  });

  it("uses overridden weights", async () => {
    const ctx = await offlineContext();
    const settings = parseSettings({
      weights: Object.fromEntries(
        [
          "correctness",
          "evidenceRecall",
          "faithfulness",
          "contextPrecision",
          "agent",
          "handoff",
          "redteam",
          "conversation",
          "killswitch",
          "drift",
          "promptflow",
          "golden",
          "performance",
        ].map((k) => [k, 0]),
      ),
    });
    const e = await evaluate({ ...ctx, settings }, BASELINE_CONFIG, ctx.data.golden);
    expect(e.summary.overall).toBeCloseTo(e.summary.security, 10);
  });

  it("only mutates the chosen attack variants", () => {
    expect(generateAttacks(["plain"]).map((a) => a.mutator)).toEqual(["plain", "plain", "plain"]);
  });
});

describe("optimizer controls", () => {
  it("round limit 0 only measures", async () => {
    const ctx = await offlineContext();
    const r = await simulate(
      { ...ctx, settings: parseSettings({ optimizer: { maxRounds: 0 } }) },
      BASELINE_CONFIG,
    );
    expect(r.rounds).toEqual([]);
    expect(r.final.config).toEqual(BASELINE_CONFIG);
  });

  it("works only on the allowed areas and never on blocked proposals", async () => {
    const ctx = await offlineContext();
    const settings = parseSettings({
      optimizer: { areas: ["security", "agent"], blockProposals: ["guardrail:pii"] },
    });
    const r = await simulate({ ...ctx, settings }, BASELINE_CONFIG);
    expect(r.rounds.every((x) => ["security", "agent"].includes(x.area))).toBe(true);
    expect(r.final.config.chunking).toEqual(BASELINE_CONFIG.chunking);
    expect(r.final.config.guardrails.outputPiiFilter).toBe(false);
    expect(r.final.config.guardrails.inputFilter).toBe(true);
  });

  it("gate thresholds are adjustable", () => {
    const s = (overall: number, correctness = 0.5) =>
      ({ overall, security: 1, redteam: 1, holdout: { correctness } }) as never;
    expect(accepts(s(0.5), s(0.55)).ok).toBe(true);
    expect(accepts(s(0.5), s(0.55), { minImprovement: 0.1 }).ok).toBe(false);
    expect(accepts(s(0.5, 0.6), s(0.7, 0.5)).ok).toBe(false);
    expect(accepts(s(0.5, 0.6), s(0.7, 0.5), { maxHoldoutCorrectnessDrop: 0.2 }).ok).toBe(true);
  });
});

describe("reports", () => {
  it("renders the html report safely and mentions switched-off suites", async () => {
    const ctx = await offlineContext();
    const settings = withOverrides(DEFAULT_SETTINGS, { only: ["security"], rounds: 1 });
    const result = await simulate({ ...ctx, settings }, BASELINE_CONFIG);
    result.final.findings.push({
      code: "X<script>alert(1)</script>",
      severity: "low",
      message: '<img src=x onerror="alert(1)">',
      evidence: ["a & b"],
    });
    const html = renderHtmlReport(result, { ...meta, settings });
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("a &amp; b");
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("Switched off");
    expect(html).not.toContain("Agent scenarios passed");

    const md = renderReport(result, { ...meta, settings });
    expect(md).toContain("## Lab settings");
    expect(md).not.toContain("Agent scenarios passed");
  });
});
