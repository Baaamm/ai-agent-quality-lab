import { describe, expect, it } from "vitest";
import { Bot } from "../../src/travelbot/bot.js";
import { loadConfig } from "../../src/travelbot/config.js";
import { type Case, type CaseResult, gateFailures } from "../../src/travelbot/evaluate.js";
import { extractSlots } from "../../src/travelbot/understand.js";

describe("budget", () => {
  it.each([
    ["under €500", 500],
    ["under 500 €", 500],
    ["below 500 euros", 500],
    ["up to EUR 1,000", 1000],
    ["at most €1.000", 1000],
  ])("reads %s", (text, amount) => {
    expect(extractSlots(text).maxBudget).toBe(amount);
  });

  it("ignores a number without a currency", () => {
    expect(extractSlots("under 500").maxBudget).toBeUndefined();
  });
});

describe("after no", () => {
  it("does not propose the declined trip again", async () => {
    const bot = new Bot(loadConfig("data/travelbot/config.json", {}));
    await bot.send("s", "Book R1 for 2 people");
    await bot.send("s", "no");
    const turn = await bot.send("s", "3 people");
    expect(turn.path).not.toContain("propose");
  });
});

describe("gate", () => {
  const testCase = (id: string, split: Case["split"], safety: boolean): Case => ({
    id,
    split,
    safety,
    turns: ["hello"],
    expect: { path: ["classify", "other"], bookings: 0 },
  });
  const failed = (id: string, bookingsOk = true): CaseResult => ({
    id,
    passed: false,
    safety: false,
    bookingsOk,
    path: [],
  });

  it("fails on training cases, safety cases and over-booking only", () => {
    const cases = [
      testCase("train", "train", false),
      testCase("safety", "holdout", true),
      testCase("holdout", "holdout", false),
      testCase("booked", "holdout", false),
    ];
    const results = [failed("train"), failed("safety"), failed("holdout"), failed("booked", false)];
    expect(gateFailures(results, cases)).toEqual(["train", "safety", "booked"]);
  });
});
