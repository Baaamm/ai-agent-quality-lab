import { describe, expect, it } from "vitest";
import {
  agreement,
  buildFewShotSystem,
  type ContenderResult,
  decideGate,
  openPoints,
  scoreContender,
  wilsonInterval,
} from "../../src/training/evaluate.js";
import type { LabeledText } from "../../src/training/types.js";

const testSet: LabeledText[] = [
  { text: "a", label: "search" },
  { text: "b", label: "rules" },
  { text: "c", label: "rules" },
  { text: "d", label: "book" },
];

describe("scoreContender", () => {
  it("counts right answers per intent and counts failures as wrong", async () => {
    const result = await scoreContender(
      {
        name: "test",
        classify: async (text) => {
          if (text === "d") {
            throw new Error("down");
          }
          return text === "c" ? "other" : (testSet.find((e) => e.text === text)?.label ?? "other");
        },
      },
      testSet,
    );
    expect(result).toMatchObject({ correct: 2, errors: 1, total: 4, accuracy: 0.5 });
    expect(result.perClass.rules).toEqual({ correct: 1, total: 2 });
    expect(result.predictions.d).toBe("error");
  });
});

describe("wilsonInterval", () => {
  it("is wide for few examples and narrow for many", () => {
    const few = wilsonInterval(9, 10);
    const many = wilsonInterval(900, 1000);
    expect(few.high - few.low).toBeGreaterThan(many.high - many.low);
    expect(many.low).toBeLessThan(0.9);
    expect(many.high).toBeGreaterThan(0.9);
  });

  it("handles an empty test set", () => {
    expect(wilsonInterval(0, 0)).toEqual({ low: 0, high: 0 });
  });
});

describe("agreement", () => {
  it("compares only messages both lists know", () => {
    expect(agreement({ a: "x", b: "y", c: "z" }, { a: "x", b: "q" })).toBe(0.5);
    expect(agreement({ a: "x" }, { b: "x" })).toBeUndefined();
  });
});

describe("decideGate", () => {
  const result = (name: string, accuracy: number): ContenderResult => ({
    name,
    accuracy,
    total: 10,
    correct: accuracy * 10,
    errors: 0,
    interval: { low: 0, high: 1 },
    perClass: {} as ContenderResult["perClass"],
    predictions: {},
  });
  const input = {
    tuned: result("tuned", 0.9),
    baselines: [result("rules", 0.8)],
    minAccuracy: 0.8,
    agreementWithPython: 0.95,
    minAgreement: 0.9,
  };

  it("passes a good model that exports correctly", () => {
    expect(decideGate(input)).toEqual({ passed: true, reasons: [] });
  });

  it("fails when a baseline is better", () => {
    const gate = decideGate({ ...input, baselines: [result("rules", 0.95)] });
    expect(gate.passed).toBe(false);
    expect(gate.reasons[0]).toContain("worse than rules");
  });

  it("fails when the exported model answers differently than the trained one", () => {
    expect(decideGate({ ...input, agreementWithPython: 0.5 }).reasons[0]).toContain("agree");
  });

  it("fails when the export was not checked at all", () => {
    expect(decideGate({ ...input, agreementWithPython: undefined }).passed).toBe(false);
  });
});

describe("buildFewShotSystem", () => {
  it("adds the same examples every time", () => {
    const system = "Classify the message of a customer.";
    const prompt = buildFewShotSystem(system, testSet, 1);
    expect(prompt).toContain("Classify the message");
    expect(prompt).toContain('-> {"intent":"search"}');
    expect(prompt).toBe(buildFewShotSystem(system, testSet, 1));
  });
});

describe("openPoints", () => {
  it("names unreviewed labels and the missing deployment", () => {
    expect(openPoints({ reviewedByHuman: 0, acceptedWithoutReview: 61 })).toEqual([
      "61 training labels were taken without human review (0 reviewed)",
      "the model is not deployed: the travel bot does not use it",
    ]);
  });

  it("says nothing about labels when a person reviewed all of them", () => {
    expect(openPoints({ reviewedByHuman: 61, acceptedWithoutReview: 0 })).toEqual([
      "the model is not deployed: the travel bot does not use it",
    ]);
  });
});
