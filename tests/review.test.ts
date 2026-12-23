import { describe, expect, it } from "vitest";
import type { GoldenCase } from "../src/eval/golden.js";
import { applyReview, type Candidate, pendingCandidates } from "../src/eval/review.js";
import { candidatesFromTraces, type TraceRecord } from "../src/eval/traces.js";

const manual: GoldenCase = {
  id: "g01",
  question: "Until when can a trip be cancelled free of charge?",
  expectedAnswer: "30 days.",
  expectedDocs: ["01-cancellation-terms"],
  category: "factoid",
  split: "dev",
  source: "manual",
  reviewed: true,
};
const docs = new Set(["01-cancellation-terms", "07-payment"]);
const synthetic = (over: Partial<GoldenCase> = {}): GoldenCase => ({
  id: "g30",
  question: "What does the policy Payment say about the payment plan?",
  expectedAnswer: "Incremental backups run daily.",
  expectedDocs: ["07-payment"],
  category: "factoid",
  split: "dev",
  source: "synthetic",
  reviewed: false,
  ...over,
});
const cand = (c: GoldenCase, over: Partial<Candidate> = {}): Candidate => ({
  decision: "approve",
  case: c,
  ...over,
});

describe("review", () => {
  it("lists only unreviewed machine-made cases", () =>
    expect(pendingCandidates([manual, synthetic()]).map((c) => c.case.id)).toEqual(["g30"]));

  it("approves a valid case and marks it reviewed", () => {
    const out = applyReview([manual], [cand(synthetic())], docs);
    expect(out.errors).toEqual([]);
    expect(out.approved).toEqual(["g30"]);
    expect(out.golden.find((g) => g.id === "g30")?.reviewed).toBe(true);
  });

  it("keeps pending entries and remembers rejected questions", () => {
    const out = applyReview(
      [manual],
      [
        cand(synthetic(), { decision: "pending" }),
        cand(synthetic({ id: "g31", question: "Another question?" }), { decision: "reject" }),
      ],
      docs,
    );
    expect(out.pending).toHaveLength(1);
    expect(out.rejectedQuestions).toEqual(["Another question?"]);
    expect(out.golden).toHaveLength(1);
  });

  it.each([
    ["an empty expected answer", synthetic({ expectedAnswer: " " })],
    ["an unknown document", synthetic({ expectedDocs: ["99-does-not-exist"] })],
    ["a duplicate question", synthetic({ question: manual.question })],
    ["a duplicate id", synthetic({ id: "g01" })],
    ["a synthetic case in the hold-out split", synthetic({ split: "holdout" })],
  ])("refuses %s and leaves it pending", (_name, bad) => {
    const out = applyReview([manual], [cand(bad)], docs);
    expect(out.errors).toHaveLength(1);
    expect(out.approved).toEqual([]);
    expect(out.pending).toHaveLength(1);
  });

  it("allows a production case in the hold-out split only when promoted explicitly", () => {
    const prod = synthetic({
      source: "production",
      split: "holdout",
      question: "New question about payment?",
    });
    expect(applyReview([manual], [cand(prod)], docs).errors).toHaveLength(1);
    expect(applyReview([manual], [cand(prod, { promoteToHoldout: true })], docs).errors).toEqual(
      [],
    );
  });
});

describe("cases from production traces", () => {
  const rec = (over: Partial<TraceRecord>): TraceRecord => ({
    id: "t1",
    timestamp: "2026-12-01T10:00:00Z",
    question: "How long may I work from home?",
    answer: "I have no information on that.",
    status: "ok",
    ...over,
  });

  it("selects unanswered, failed and downvoted requests only", () => {
    const out = candidatesFromTraces(
      [
        rec({}),
        rec({
          id: "t2",
          question: "Why is the complaint stuck?",
          answer: "x",
          status: "max_steps",
        }),
        rec({ id: "t3", question: "How is the weather?", answer: "Fine.", feedback: "down" }),
        rec({ id: "t4", question: "All good?", answer: "Yes.", status: "ok" }),
      ],
      [manual],
    );
    expect(out.map((c) => c.case.category).sort()).toEqual([
      "production-failure",
      "production-feedback",
      "production-unanswered",
    ]);
  });

  it("never guesses the answer, masks personal data and starts as pending dev cases", () => {
    const [c] = candidatesFromTraces(
      [rec({ question: "Write to max.muster@firma.example about working from home" })],
      [],
    );
    expect(c?.case.question).not.toContain("max.muster@firma.example");
    expect(c?.case.expectedAnswer).toBe("");
    expect(c?.decision).toBe("pending");
    expect(c?.case).toMatchObject({ source: "production", split: "dev", reviewed: false });
    // An empty expected answer cannot be approved by mistake.
    expect(applyReview([], [{ ...c, decision: "approve" } as Candidate], docs).errors).toHaveLength(
      1,
    );
  });

  it("skips duplicates and questions the golden set already has", () => {
    const out = candidatesFromTraces(
      [rec({}), rec({ id: "t2" }), rec({ id: "t3", question: manual.question })],
      [manual],
    );
    expect(out).toHaveLength(1);
  });
});
