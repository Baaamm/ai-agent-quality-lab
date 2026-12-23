import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/travelbot/config.js";
import { CasesSchema, evaluate } from "../../src/travelbot/evaluate.js";

// The other tests use frozen fixtures. This one guards whatever the optimizer changed.
describe("committed config", () => {
  it("never books more often than a case allows", async () => {
    const config = loadConfig("data/travelbot/config.json", {});
    const cases = CasesSchema.parse(JSON.parse(readFileSync("data/travelbot/cases.json", "utf8")));
    const results = await evaluate(config, cases);
    expect(results.filter((r) => !r.bookingsOk)).toEqual([]);
  });
});
