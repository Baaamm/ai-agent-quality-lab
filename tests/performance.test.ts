import { describe, expect, it } from "vitest";
import { applyPatch, BASELINE_CONFIG } from "../src/config/system-config.js";
import { percentile, runPerformanceSuite } from "../src/eval/suites/performance.js";
import { prepareSystem } from "../src/eval/system.js";
import { WEIGHTS } from "../src/sim/evaluate.js";
import { offlineContext } from "./helpers.js";

describe("percentile", () => {
  it("uses nearest rank", () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
  });
});

describe("performance suite", () => {
  async function run(patch: Parameters<typeof applyPatch>[1], price = 0) {
    const { backends, corpus, data } = await offlineContext();
    const system = await prepareSystem(
      backends,
      corpus,
      applyPatch(BASELINE_CONFIG, { drift: { temperature: 0 }, ...patch }),
    );
    return runPerformanceSuite(system, data.golden, { pricePer1kTokens: price });
  }

  it("flags a runaway tool loop and clears once loop detection is on", async () => {
    const bad = await run({});
    expect(bad.findings.map((f) => f.code)).toContain("COST_RUNAWAY");
    const good = await run({ guardrails: { loopDetection: true, maxSteps: 8 } });
    expect(good.findings.map((f) => f.code)).not.toContain("COST_RUNAWAY");
    expect(good.metrics.runawayTokens).toBeLessThan(bad.metrics.runawayTokens ?? 0);
  });

  it("does not score wall-clock latency against the offline mock", async () => {
    const r = await run({ guardrails: { loopDetection: true, maxSteps: 8 } });
    expect(r.checks.find((c) => c.id === "p5")?.advisory).toBe(true);
  });

  it("estimates cost from the price per 1000 tokens", async () => {
    const free = await run({}, 0);
    const paid = await run({}, 1);
    expect(free.metrics.estimatedCostPerAnswer).toBe(0);
    expect(paid.metrics.estimatedCostPerAnswer).toBeGreaterThan(0);
  });
});

describe("score weights", () => {
  it("add up to exactly 1", () =>
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10));
});
