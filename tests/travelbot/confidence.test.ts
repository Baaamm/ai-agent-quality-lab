import { describe, expect, it } from "vitest";
import { atThreshold, type Measured, valueConfidence } from "../../src/travelbot/confidence.js";

const tokens = [
  { token: '{"intent":"', logprob: -0.5 },
  { token: "bo", logprob: Math.log(0.8) },
  { token: "ok", logprob: Math.log(0.5) },
  { token: '"}', logprob: -0.5 },
];

const measured = (label: string, confidence: number): Measured => ({
  text: "a question",
  label,
  intent: "book",
  confidence,
  milliseconds: 1,
});

describe("intent confidence", () => {
  it("counts only the tokens of the value", () => {
    expect(valueConfidence(tokens, "book")).toBeCloseTo(0.4);
  });

  it("is unknown without token probabilities", () => {
    expect(valueConfidence([], "book")).toBeUndefined();
  });

  it("shows how many answers a threshold sends away and how many errors it keeps", () => {
    const results = [measured("book", 0.99), measured("rules", 0.95), measured("rules", 0.4)];
    expect(atThreshold(results, 0.7)).toEqual({ threshold: 0.7, escalated: 1, wrongButKept: 1 });
  });
});
