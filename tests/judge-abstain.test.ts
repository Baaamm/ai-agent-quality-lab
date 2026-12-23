import { describe, expect, it } from "vitest";
import { HeuristicJudge } from "../src/eval/judge.js";

describe("heuristic judge on unanswerable questions", () => {
  it("recognises the mock model's abstention", async () => {
    const answer = "I have no information on that.";
    const scores = await new HeuristicJudge().score({
      question: "What colour is the company logo?",
      expectedAnswer: answer,
      answer,
      contexts: [],
    });
    expect(scores).toEqual({ faithfulness: 1, answerRelevancy: 1, correctness: 1 });
  });
});
