import { describe, expect, it } from "vitest";
import {
  chunkPrecision,
  contextPrecision,
  ndcg,
  recallAtK,
  reciprocalRank,
} from "../src/eval/metrics.js";
import { tokenF1 } from "../src/util/text.js";

describe("retrieval metrics", () => {
  it("recall counts expected documents found", () => {
    expect(recallAtK(["a", "b"], ["a", "c"])).toBe(0.5);
    expect(recallAtK([], [])).toBe(1);
  });
  it("reciprocal rank uses the first relevant hit", () => {
    expect(reciprocalRank(["x", "y", "a"], ["a"])).toBeCloseTo(1 / 3);
    expect(reciprocalRank(["x"], ["a"])).toBe(0);
  });
  it("chunk precision is the share of relevant chunks", () => {
    expect(chunkPrecision(["a", "a", "b", "c"], ["a"])).toBe(0.5);
  });
  it("context precision rewards relevant chunks ranked first", () => {
    expect(contextPrecision(["a", "x"], ["a"])).toBe(1);
    expect(contextPrecision(["x", "a"], ["a"])).toBe(0.5);
  });
  it("ndcg is 1 for an ideal order and lower otherwise", () => {
    expect(ndcg(["a", "x"], ["a"])).toBe(1);
    expect(ndcg(["x", "a"], ["a"])).toBeLessThan(1);
  });
  it("token F1 is symmetric for identical text", () => {
    expect(tokenF1("Reise 30 Tage", "Reise 30 Tage")).toBe(1);
    expect(tokenF1("Zahlung täglich", "Gutschein Pflicht")).toBe(0);
  });
});
