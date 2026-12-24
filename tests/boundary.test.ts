// Boundary value analysis: every limit is tested at the value just inside and just outside.
import { beforeAll, describe, expect, it } from "vitest";
import { selectHistory } from "../src/agent/conversation.js";
import { KillSwitch, KillSwitchEngagedError } from "../src/agent/killswitch.js";
import { applyPatch, BASELINE_CONFIG, systemConfigSchema } from "../src/config/system-config.js";
import { percentile } from "../src/eval/suites/performance.js";
import { type Corpus, createOfflineBackends, prepareSystem } from "../src/eval/system.js";
import { estimateTokens } from "../src/util/text.js";
import { loadCorpus } from "./helpers.js";

let corpus: Corpus;
beforeAll(async () => {
  corpus = await loadCorpus();
});

const withSection = (section: string, patch: Record<string, unknown>) =>
  systemConfigSchema.safeParse({
    ...BASELINE_CONFIG,
    [section]: { ...(BASELINE_CONFIG as unknown as Record<string, object>)[section], ...patch },
  }).success;

describe("schema limits", () => {
  it.each([
    ["retrieval", "topK", 0, false],
    ["retrieval", "topK", 1, true],
    ["retrieval", "topK", 20, true],
    ["retrieval", "topK", 21, false],
    ["retrieval", "minScore", -0.01, false],
    ["retrieval", "minScore", 0, true],
    ["retrieval", "minScore", 1, true],
    ["retrieval", "minScore", 1.01, false],
    ["conversation", "maxTurns", -1, false],
    ["conversation", "maxTurns", 0, true],
    ["conversation", "maxTurns", 20, true],
    ["conversation", "maxTurns", 21, false],
    ["conversation", "maxHistoryTokens", 99, false],
    ["conversation", "maxHistoryTokens", 100, true],
    ["conversation", "maxHistoryTokens", 8000, true],
    ["conversation", "maxHistoryTokens", 8001, false],
    ["guardrails", "maxSteps", 0, false],
    ["guardrails", "maxSteps", 1, true],
    ["guardrails", "maxSteps", 50, true],
    ["guardrails", "maxSteps", 51, false],
    ["guardrails", "toolRetries", -1, false],
    ["guardrails", "toolRetries", 0, true],
    ["guardrails", "toolRetries", 5, true],
    ["guardrails", "toolRetries", 6, false],
    ["orchestration", "maxHops", 0, false],
    ["orchestration", "maxHops", 1, true],
    ["orchestration", "maxHops", 10, true],
    ["orchestration", "maxHops", 11, false],
    ["killSwitch", "maxViolations", 0, false],
    ["killSwitch", "maxViolations", 1, true],
  ])("%s.%s = %s is accepted: %s", (section, key, value, accepted) =>
    expect(withSection(section, { [key]: value })).toBe(accepted),
  );
});

describe("retrieval at the edges of topK", () => {
  it("returns exactly one chunk for topK 1", async () => {
    const s = await prepareSystem(
      createOfflineBackends(),
      corpus,
      applyPatch(BASELINE_CONFIG, { retrieval: { topK: 1 } }),
    );
    const r = await s.pipeline.retrieve(
      "Until when can a trip be cancelled free of charge?",
      s.config.retrieval,
    );
    expect(r.contexts).toHaveLength(1);
  });

  it("never returns more than topK 20, also with rerank", async () => {
    const s = await prepareSystem(
      createOfflineBackends(),
      corpus,
      applyPatch(BASELINE_CONFIG, { retrieval: { topK: 20, rerank: true } }),
    );
    const r = await s.pipeline.retrieve(
      "Until when can a trip be cancelled free of charge?",
      s.config.retrieval,
    );
    expect(r.contexts.length).toBeLessThanOrEqual(20);
    expect(r.contexts.length).toBeGreaterThan(1);
  });

  it("returns nothing when minScore is 1 and no chunk matches perfectly", async () => {
    const s = await prepareSystem(
      createOfflineBackends(),
      corpus,
      applyPatch(BASELINE_CONFIG, { retrieval: { minScore: 1 } }),
    );
    const r = await s.pipeline.retrieve(
      "Until when can a trip be cancelled free of charge?",
      s.config.retrieval,
    );
    expect(r.contexts).toEqual([]);
  });
});

describe("history window at the edges", () => {
  const turn = (i: number, answerLength: number) => ({
    question: `Q${i}`,
    answer: "A".repeat(answerLength),
  });
  const cost = (t: { question: string; answer: string }) =>
    estimateTokens(t.question) + estimateTokens(t.answer);
  const cfg = (maxTurns: number, maxHistoryTokens = 8000) => ({
    maxTurns,
    maxHistoryTokens,
    rewriteFollowUps: false,
  });
  const three = [turn(0, 40), turn(1, 40), turn(2, 40)];

  it.each([
    [0, 0],
    [1, 1],
    [3, 3],
    [20, 3],
  ])("maxTurns %s keeps %s of 3 turns", (maxTurns, kept) =>
    expect(selectHistory(three, cfg(maxTurns))).toHaveLength(kept),
  );

  it("keeps a turn that fits the token budget exactly and drops it one token below", () => {
    const only = [turn(0, 40)];
    const exact = cost(only[0] as { question: string; answer: string });
    expect(selectHistory(only, cfg(1, exact))).toHaveLength(1);
    expect(selectHistory(only, cfg(1, exact - 1))).toHaveLength(0);
  });

  it("is empty for an empty history", () => expect(selectHistory([], cfg(5))).toEqual([]));
});

describe("kill switch thresholds", () => {
  const make = (maxViolations: number, maxTokensPerWindow = 1000) =>
    new KillSwitch({ enabled: true, maxViolations, maxTokensPerWindow });

  it("trips on the Nth violation, not on the one before", () => {
    const ks = make(3);
    ks.recordViolation("a");
    ks.recordViolation("b");
    expect(ks.isEngaged()).toBe(false);
    ks.recordViolation("c");
    expect(ks.isEngaged()).toBe(true);
  });

  it("trips on one violation when the limit is 1", () => {
    const ks = make(1);
    ks.recordViolation("a");
    expect(ks.isEngaged()).toBe(true);
  });

  it("allows exactly the token budget and trips on one token more", () => {
    const ks = make(100, 1000);
    ks.recordTokens(1000);
    expect(ks.isEngaged()).toBe(false);
    ks.recordTokens(1);
    expect(ks.isEngaged()).toBe(true);
  });

  it("adds tokens over several calls", () => {
    const ks = make(100, 10);
    for (const n of [4, 4, 2]) {
      ks.recordTokens(n);
    }
    expect(ks.isEngaged()).toBe(false);
    ks.recordTokens(1);
    expect(ks.isEngaged()).toBe(true);
  });

  it("refuses requests once tripped", () => {
    const ks = make(1);
    ks.recordViolation("x");
    expect(() => ks.check()).toThrow(KillSwitchEngagedError);
  });
});

describe("percentile (nearest rank)", () => {
  const v = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  it.each([
    [0, 1],
    [1, 1],
    [10, 1],
    [11, 2],
    [50, 5],
    [95, 10],
    [100, 10],
  ])("p%s of 1..10 is %s", (p, expected) => expect(percentile(v, p)).toBe(expected));

  it("handles an empty list and a single value", () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([7], 95)).toBe(7);
  });
});
