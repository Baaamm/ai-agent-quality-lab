import { describe, expect, it } from "vitest";
import { describeVotes, proposeLabel, proposeLabels } from "../../src/training/propose.js";

describe("proposeLabel", () => {
  it("accepts a label automatically when two voters agree", () => {
    const proposal = proposeLabel("Can I cancel?", { seed: "rules", rules: "rules" });
    expect(proposal).toMatchObject({ label: "rules", status: "auto" });
  });

  it("asks for a review when the voters disagree and takes the written label first", () => {
    const proposal = proposeLabel("Is the booking refundable?", { seed: "rules", rules: "book" });
    expect(proposal).toMatchObject({ label: "rules", status: "review" });
  });

  it("prefers the model over the rules when there is no written label", () => {
    const proposal = proposeLabel("x", { model: "search", rules: "other" });
    expect(proposal).toMatchObject({ label: "search", status: "review" });
  });

  it("does not trust a single voter", () => {
    expect(proposeLabel("x", { rules: "book" }).status).toBe("review");
  });

  it("fails when nobody voted", () => {
    expect(() => proposeLabel("x", {})).toThrow("Nobody voted");
  });
});

describe("proposeLabels", () => {
  it("collects the written label and the answers of the voters", async () => {
    const proposals = await proposeLabels([{ text: "a", label: "search" }, { text: "b" }], {
      rules: async (text) => (text === "a" ? "search" : "other"),
      model: async () => undefined,
    });
    expect(proposals.map((proposal) => proposal.status)).toEqual(["auto", "review"]);
    expect(proposals[1]?.votes).toEqual({ rules: "other" });
  });

  it("describes the votes for the reviewer", () => {
    expect(describeVotes({ rules: "book", seed: "rules" })).toBe("seed=rules, rules=book");
  });
});
