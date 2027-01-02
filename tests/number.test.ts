import { describe, expect, it } from "vitest";
import { parseCount, parseNumber, parseShare } from "../src/util/number.js";

describe("numbers from the command line", () => {
  it("rejects a typo instead of turning it into NaN", () => {
    expect(() => parseShare("80%", "--min-accuracy")).toThrow("--min-accuracy");
    expect(() => parseNumber("", "--seed")).toThrow("--seed");
  });

  it("keeps a share between 0 and 1", () => {
    expect(parseShare("0.8", "--min-accuracy")).toBe(0.8);
    expect(() => parseShare("80", "--min-accuracy")).toThrow("between 0 and 1");
  });

  it("needs at least one round", () => {
    expect(parseCount("5", "SIM_ROUNDS")).toBe(5);
    expect(() => parseCount("0", "SIM_ROUNDS")).toThrow("at least 1");
  });
});
