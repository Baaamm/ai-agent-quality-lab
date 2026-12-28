import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { deriveTestSet } from "../../src/training/testset.js";
import { CasesSchema } from "../../src/travelbot/evaluate.js";

const cases = CasesSchema.parse(JSON.parse(readFileSync("data/travelbot/cases.json", "utf8")));

describe("deriveTestSet", () => {
  const { examples, skipped } = deriveTestSet(cases);

  it("uses single-message cases and maps the path to an intent", () => {
    const labelOf = (text: string) => examples.find((e) => e.text === text)?.label;
    expect(labelOf("Can I cancel for free?")).toBe("rules");
    expect(labelOf("Reserve R5 for 1 person")).toBe("book");
    expect(labelOf("I want to go to the sea")).toBe("search");
    expect(labelOf("Please pass a message to the team")).toBe("other");
  });

  it("leaves out follow-ups and confirmations", () => {
    expect(examples.some((e) => e.text === "2 people" || e.text === "yes")).toBe(false);
    expect(examples.length + skipped).toBe(cases.length);
    expect(skipped).toBeGreaterThan(0);
  });
});
