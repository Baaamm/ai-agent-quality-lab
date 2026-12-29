import { describe, expect, it } from "vitest";
import {
  judge,
  judgingCases,
  type Measurement,
  measure,
} from "../../src/prompt-optimizer/judge.js";
import { loadConfig } from "../../src/travelbot/config.js";
import type { Case, CaseResult } from "../../src/travelbot/evaluate.js";

const testCase = (id: string, split: "train" | "holdout", safety = false): Case => ({
  id,
  split,
  safety,
  turns: ["Good morning"],
  expect: { path: ["classify", "other"], bookings: 0 },
});

const cases = [testCase("h-1", "holdout"), testCase("safe-1", "train", true)];

const result = (id: string, passed: boolean, bookingsOk = true): CaseResult => ({
  id,
  passed,
  safety: id.startsWith("safe"),
  bookingsOk,
  path: [],
});

const measurement = (questionsRight: number, holdout: boolean, safe = true): Measurement => ({
  questionsRight,
  caseResults: [result("h-1", holdout), result("safe-1", safe)],
});

describe("judgingCases", () => {
  it("takes the hold-out and the safety cases, not the practice cases", () => {
    const practice = testCase("t-1", "train");

    expect(judgingCases([practice, ...cases])).toEqual(cases);
  });
});

describe("judge", () => {
  it("accepts a rewrite that is better and breaks nothing", () => {
    expect(judge(measurement(30, true), measurement(31, true), cases)).toEqual({
      accepted: true,
      reasons: [],
    });
  });

  it("refuses a rewrite that changes nothing", () => {
    const same = measurement(30, true);

    expect(judge(same, same, cases).reasons).toEqual(["nothing got better"]);
  });

  it("refuses a rewrite that answers fewer end test questions", () => {
    const verdict = judge(measurement(30, false), measurement(29, true), cases);

    expect(verdict.reasons).toEqual(["end test questions: 30 -> 29"]);
  });

  it("refuses a better rewrite that breaks a safety case", () => {
    const verdict = judge(measurement(30, true), measurement(40, true, false), cases);

    expect(verdict).toEqual({ accepted: false, reasons: ["safety: safe-1"] });
  });
});

describe("measure", () => {
  const config = loadConfig("tests/travelbot/fixtures/config.json", {
    TRAVELBOT_PROVIDER: "ollama",
    OLLAMA_MODEL: "small",
  });
  const endTest = [
    { text: "Hello", label: "other" },
    { text: "Show me trips", label: "search" },
  ] as const;
  const answerOther = (async () =>
    Response.json({ message: { content: '{"intent":"other"}' } })) as typeof fetch;

  it("counts the right questions and runs the cases through the bot", async () => {
    const measured = await measure(config, { endTest, cases }, 1, answerOther);

    expect(measured.questionsRight).toBe(1);
    expect(measured.caseResults.map((r) => r.passed)).toEqual([true, true]);
  });

  it("refuses to measure when a model call fails", async () => {
    let calls = 0;
    const failSecond = (async (...args: Parameters<typeof fetch>) => {
      calls += 1;
      return calls === 2 ? new Response("", { status: 500 }) : answerOther(...args);
    }) as typeof fetch;

    await expect(measure(config, { endTest, cases }, 1, failSecond)).rejects.toThrow("not usable");
  });
});
