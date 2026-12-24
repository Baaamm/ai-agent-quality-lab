import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, parseSettings } from "../src/config/lab-settings.js";
import { BASELINE_CONFIG } from "../src/config/system-config.js";
import { renderRoundReport, roundFileName } from "../src/sim/report.js";
import { type RoundInfo, simulate } from "../src/sim/runner.js";
import { offlineContext } from "./helpers.js";

const meta = { mode: "offline", judge: "j", model: "m", startedAt: "t" };

const run = async (maxRounds: number) => {
  const ctx = await offlineContext();
  const seen: RoundInfo[] = [];
  const result = await simulate({ ...ctx, settings: DEFAULT_SETTINGS }, BASELINE_CONFIG, {
    maxRounds,
    hooks: { onRound: (info) => void seen.push(info) },
  });
  return { result, seen };
};

describe("round reports", () => {
  it("calls the hook once per round, in order, with matching before and after", async () => {
    const { result, seen } = await run(4);
    expect(seen.map((s) => s.record.round)).toEqual(result.rounds.map((r) => r.round));
    expect(seen).toHaveLength(result.rounds.length);
    for (const [i, s] of seen.entries()) {
      expect(s.before.summary.overall).toBeCloseTo(s.record.before.overall, 10);
      expect(s.after.summary.overall).toBeCloseTo(s.record.after.overall, 10);
      if (i > 0) {
        expect(s.before.summary.overall).toBeCloseTo(seen[i - 1]?.after.summary.overall ?? 0, 10);
      }
    }
  });

  it("describes findings, proposals, numbers and configuration changes", async () => {
    const { seen } = await run(2);
    const text = renderRoundReport(seen[1] as RoundInfo, meta);
    expect(text).toContain("# Round 2: security");
    for (const heading of [
      "## Findings this round worked on",
      "## Proposals and gate decisions",
      "## What changed in the numbers",
      "## Configuration changes in this round",
      "## Findings after the round",
    ]) {
      expect(text).toContain(heading);
    }
    expect(text).toContain("✅ accepted");
    expect(text).toMatch(/`guardrails\.inputFilter`: false → \*\*true\*\*/);
  });

  it("shows rejected proposals with their reason", async () => {
    const { seen } = await run(10);
    const rejected = seen.find((s) => s.record.decisions.some((d) => !d.accepted));
    expect(rejected).toBeDefined();
    const text = renderRoundReport(rejected as RoundInfo, meta);
    expect(text).toContain("❌ rejected");
    expect(text).toMatch(/No metric changed|## What changed/);
  });

  it("names the file with two digits so the order is stable", () => {
    expect(roundFileName(3)).toBe("round-03.md");
    expect(roundFileName(10)).toBe("round-10.md");
  });

  it("is on by default and can be switched off", () => {
    expect(DEFAULT_SETTINGS.report.perRound).toBe(true);
    expect(parseSettings({ report: { perRound: false } }).report.perRound).toBe(false);
    expect(() => parseSettings({ report: { perRound: "no" } })).toThrow();
  });
});
