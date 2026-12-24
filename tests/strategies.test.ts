import { describe, expect, it } from "vitest";
import { applyPatch, BASELINE_CONFIG, systemConfigSchema } from "../src/config/system-config.js";
import { systemPrompt } from "../src/rag/prompts.js";
import { type BenchmarkOptions, runBenchmark } from "../src/sim/benchmark.js";
import { renderBenchmarkHtml, renderBenchmarkReport } from "../src/sim/benchmark-report.js";
import { evaluate } from "../src/sim/evaluate.js";
import { applyApproved, buildQueue } from "../src/sim/review-queue.js";
import { createEnv } from "../src/sim/strategies/env.js";
import { parseSpec, runSpec, STRATEGY_NAMES } from "../src/sim/strategies/index.js";
import { dominates } from "../src/sim/strategies/pareto.js";
import { createRng } from "../src/sim/strategies/rng.js";
import { SPACE, turn } from "../src/sim/strategies/search-space.js";
import { offlineContext } from "./helpers.js";

describe("seeded random numbers", () => {
  it("repeat exactly for the same seed and differ between seeds", () => {
    const a = createRng(7);
    const b = createRng(7);
    const c = createRng(8);
    const xs = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(xs);
    expect(Array.from({ length: 5 }, () => c.next())).not.toEqual(xs);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
  });
  it("draws integers inside the range and respects weights", () => {
    const r = createRng(1);
    for (let i = 0; i < 100; i++) {
      const v = r.int(3, 5);
      expect(v >= 3 && v <= 5).toBe(true);
    }
    expect(r.weighted([0, 0, 1])).toBe(2);
  });
});

describe("search space", () => {
  it("only produces configurations the schema accepts", () => {
    const rng = createRng(3);
    let config = BASELINE_CONFIG;
    let changed = 0;
    for (let i = 0; i < 300; i++) {
      const next = turn(rng.pick(SPACE), config, rng);
      if (!next) {
        continue;
      }
      expect(systemConfigSchema.safeParse(next).success).toBe(true);
      config = next;
      changed += 1;
    }
    expect(changed).toBeGreaterThan(20);
  });
});

describe("prompt clauses and config merging", () => {
  it("adds an extra clause to the prompt text once", () => {
    const base = systemPrompt({ version: "v1-naive", extraClauses: [] });
    const extended = systemPrompt({ version: "v1-naive", extraClauses: ["untrusted"] });
    expect(extended.length).toBeGreaterThan(base.length);
    expect(systemPrompt({ version: "v1-naive", extraClauses: ["untrusted", "untrusted"] })).toBe(
      extended,
    );
  });
  it("replaces arrays in a patch instead of merging them", () => {
    const first = applyPatch(BASELINE_CONFIG, { prompt: { extraClauses: ["untrusted"] } });
    const second = applyPatch(first, { prompt: { extraClauses: [] } });
    expect(second.prompt.extraClauses).toEqual([]);
  });
});

describe("pareto dominance", () => {
  it("needs to be at least as good everywhere and better somewhere", () => {
    expect(dominates([1, 1], [0.5, 1])).toBe(true);
    expect(dominates([1, 0.5], [0.5, 1])).toBe(false);
    expect(dominates([1, 1], [1, 1])).toBe(false);
  });
});

describe("strategy names", () => {
  it("parse single names and chains and reject unknown ones", () => {
    expect(parseSpec("rules")).toEqual(["rules"]);
    expect(parseSpec("rules+search-adaptive")).toEqual(["rules", "search-adaptive"]);
    expect(() => parseSpec("rules+magic")).toThrow(/Unknown strategy 'magic'/);
    expect(STRATEGY_NAMES).toEqual(
      expect.arrayContaining(["rules", "llm", "review", "search", "bandit", "pareto"]),
    );
  });
});

/** Identical configurations score identically offline, so all tests below may share their measurements. */
const SHARED = new Map<string, import("../src/sim/evaluate.js").Evaluation>();

describe("every strategy offline", () => {
  const BUDGET = 16;
  for (const name of STRATEGY_NAMES) {
    it(`${name}: stays inside the budget, keeps the safety scores and improves on the baseline`, async () => {
      const ctx = await offlineContext();
      const cache = SHARED;
      const env = createEnv({ ctx, budget: BUDGET, seed: 1, cache });
      const start = await env.exact(BASELINE_CONFIG, ctx.data.golden);
      const run = await runSpec(name, env, start);
      expect(env.used()).toBeLessThanOrEqual(BUDGET);
      const final = await env.exact(run.best.config, run.best.golden);
      expect(systemConfigSchema.safeParse(run.best.config).success).toBe(true);
      // The gate lets nothing through that lowers security or the red-team pass rate.
      expect(final.summary.security).toBeGreaterThanOrEqual(start.summary.security);
      expect(final.summary.redteam).toBeGreaterThanOrEqual(start.summary.redteam);
      expect(final.summary.overall).toBeGreaterThan(start.summary.overall);
    }, 120_000);
  }

  it("repeats exactly with the same seed", async () => {
    const ctx = await offlineContext();
    const cache = SHARED;
    const once = async () => {
      const env = createEnv({ ctx, budget: 15, seed: 4, noise: 0.01, cache });
      const start = await env.exact(BASELINE_CONFIG, ctx.data.golden);
      return (await runSpec("search-adaptive", env, start)).best.config;
    };
    expect(await once()).toEqual(await once());
  }, 120_000);

  it("splits the budget over a chain and passes on what a stage did not use", async () => {
    const ctx = await offlineContext();
    const env = createEnv({ ctx, budget: 30, seed: 1, cache: SHARED });
    const start = await env.exact(BASELINE_CONFIG, ctx.data.golden);
    const run = await runSpec("rules+search", env, start);
    expect(run.stages.map((s) => s.strategy)).toEqual(["rules", "search"]);
    expect(run.stages[0]?.evaluations).toBeLessThanOrEqual(15);
    expect(env.used()).toBeLessThanOrEqual(30);
  }, 120_000);

  it("stops at the budget and keeps what it had accepted", async () => {
    const ctx = await offlineContext();
    const env = createEnv({ ctx, budget: 3, seed: 1, cache: SHARED });
    const start = await env.exact(BASELINE_CONFIG, ctx.data.golden);
    const run = await runSpec("search", env, start);
    expect(env.used()).toBe(3);
    expect(run.best.summary.overall).toBeGreaterThanOrEqual(start.summary.overall);
  }, 120_000);
});

describe("benchmark", () => {
  it("compares strategies, reports the cost and renders both formats", async () => {
    const ctx = await offlineContext();
    const options: BenchmarkOptions = {
      strategies: ["rules", "search-adaptive"],
      seeds: 1,
      budget: 12,
      noise: [0, 0.01],
      target: 0.85,
    };
    const seen: string[] = [];
    const result = await runBenchmark(ctx, options, { onRun: (r) => seen.push(r.strategy) });
    expect(seen).toHaveLength(2 * 1 * 2);
    expect(result.rows).toHaveLength(4);
    for (const row of result.rows) {
      expect(row.evaluations).toBeLessThanOrEqual(12);
    }
    const md = renderBenchmarkReport(result, {
      mode: "offline",
      startedAt: "2026-01-01T00:00:00Z",
    });
    expect(md).toContain("search-adaptive");
    expect(md).toContain("Optimism");
    const html = renderBenchmarkHtml(result, {
      mode: "offline",
      startedAt: "2026-01-01T00:00:00Z",
    });
    expect(html).toContain("<svg");
    expect(html).not.toContain("<script");
  }, 300_000);
});

describe("review queue", () => {
  it("applies only the approved proposals", async () => {
    const ctx = await offlineContext();
    const evaluation = await evaluate(ctx, BASELINE_CONFIG, ctx.data.golden);
    const queue = buildQueue(evaluation, "2026-01-01T00:00:00Z");
    expect(queue.items.length).toBeGreaterThan(1);
    expect(queue.items.every((i) => i.decision === "pending")).toBe(true);
    const first = queue.items[0];
    if (!first) {
      throw new Error("no proposal");
    }
    first.decision = "approve";
    const { config, applied, skipped } = applyApproved(BASELINE_CONFIG, queue);
    expect(applied).toEqual([first.id]);
    expect(skipped).toHaveLength(queue.items.length - 1);
    expect(config).not.toEqual(BASELINE_CONFIG);
    expect(systemConfigSchema.safeParse(config).success).toBe(true);
  }, 120_000);
});
