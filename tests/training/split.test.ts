import { describe, expect, it } from "vitest";
import {
  buildDataset,
  leaksIntoTest,
  normalize,
  similarity,
  splitStratified,
  stableHash,
  toChatExample,
} from "../../src/training/split.js";
import type { LabeledText, Proposal } from "../../src/training/types.js";

const proposal = (
  text: string,
  label: Proposal["label"],
  status: Proposal["status"],
): Proposal => ({
  text,
  label,
  status,
  votes: {},
});

describe("text helpers", () => {
  it("normalizes case, punctuation and spaces", () => {
    expect(normalize("  Can I   CANCEL, please?! ")).toBe("can i cancel please");
  });

  it("finds exact and near copies of a test message", () => {
    const test = ["Are pets allowed?"];
    expect(leaksIntoTest("are pets allowed", test)).toBe(true);
    expect(leaksIntoTest("Are pets allowed on the plane?", test)).toBe(false);
    expect(similarity("a b c d", "a b c e")).toBeCloseTo(0.6);
  });

  it("hashes the same way every time", () => {
    expect(stableHash("42:hello")).toBe(stableHash("42:hello"));
    expect(stableHash("42:hello")).not.toBe(stableHash("43:hello"));
  });
});

describe("splitStratified", () => {
  const examples: LabeledText[] = [
    ...Array.from({ length: 10 }, (_, i) => ({ text: `search ${i}`, label: "search" as const })),
    ...Array.from({ length: 10 }, (_, i) => ({ text: `rules ${i}`, label: "rules" as const })),
    { text: "only one", label: "other" as const },
  ];

  it("keeps every intent in both parts and never mixes them", () => {
    const { train, validation } = splitStratified(examples, 0.2, 42);
    expect(validation.filter((e) => e.label === "search")).toHaveLength(2);
    expect(validation.filter((e) => e.label === "rules")).toHaveLength(2);
    expect(train.filter((e) => e.label === "other")).toHaveLength(1);
    expect(train.length + validation.length).toBe(examples.length);
    const trainTexts = new Set(train.map((e) => e.text));
    expect(validation.some((e) => trainTexts.has(e.text))).toBe(false);
  });

  it("gives the same split for the same seed", () => {
    expect(splitStratified(examples, 0.2, 1)).toEqual(splitStratified(examples, 0.2, 1));
  });
});

describe("toChatExample", () => {
  it("answers with the JSON the bot asks Ollama for", () => {
    const chat = toChatExample("system text", { text: "Can I cancel?", label: "rules" });
    expect(chat.messages.map((m) => m.role)).toEqual(["system", "user", "assistant"]);
    expect(chat.messages[2]?.content).toBe('{"intent":"rules"}');
  });
});

describe("buildDataset", () => {
  const base = {
    testTexts: ["Are pets allowed?"],
    validationShare: 0.5,
    seed: 1,
  };

  it("uses the human label, drops leaks, duplicates and conflicts", () => {
    const { split, report } = buildDataset({
      ...base,
      acceptUnreviewed: false,
      proposals: [
        proposal("Is it refundable?", "book", "review"),
        proposal("are pets allowed", "rules", "auto"),
        proposal("Find a trip", "search", "auto"),
        proposal("find a trip!", "search", "auto"),
        proposal("Lock in R1", "book", "auto"),
        proposal("lock in r1", "other", "auto"),
        proposal("Hello there", "other", "review"),
      ],
      reviewed: [{ text: "Is it refundable?", label: "rules" }],
    });
    const all = [...split.train, ...split.validation];
    expect(all.find((e) => e.text === "Is it refundable?")?.label).toBe("rules");
    expect(report).toMatchObject({
      reviewedByHuman: 1,
      droppedAsTestLeak: 1,
      droppedAsDuplicate: 1,
      droppedAsConflict: 2,
      waitingForReview: 1,
    });
    expect(all.some((e) => e.text === "Hello there")).toBe(false);
  });

  it("can take unreviewed proposals when asked to", () => {
    const { report } = buildDataset({
      ...base,
      acceptUnreviewed: true,
      proposals: [proposal("Hello there", "other", "review")],
      reviewed: [],
    });
    expect(report).toMatchObject({ acceptedWithoutReview: 1, waitingForReview: 0 });
  });

  it("warns about intents with too few examples", () => {
    const { report } = buildDataset({
      ...base,
      acceptUnreviewed: true,
      proposals: [proposal("Find a trip", "search", "auto")],
      reviewed: [],
    });
    expect(report.warnings.some((warning) => warning.includes('"book"'))).toBe(true);
  });
});
