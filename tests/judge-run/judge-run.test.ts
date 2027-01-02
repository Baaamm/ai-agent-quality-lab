import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { GoldenCase } from "../../src/eval/golden.js";
import type { Judge } from "../../src/eval/judge.js";
import { parseVerdict, SingleCallJudge } from "../../src/judge-run/grader.js";
import { PacedClient } from "../../src/judge-run/paced-client.js";
import { renderReport } from "../../src/judge-run/report.js";
import { type Control, gradeControls } from "../../src/judge-run/run.js";
import { type ChatClient, type ChatResponse, LlmError } from "../../src/llm/types.js";

const reply = (content: string): ChatResponse => ({
  content,
  toolCalls: [],
  usage: { promptTokens: 0, completionTokens: 0 },
  model: "test",
});
const VERDICT = '{"faithfulness": 1, "answerRelevancy": 0.5, "correctness": 0}';
const NO_WAIT = { intervalMs: 0, backoffMs: 0, maxAttempts: 3 };
const golden: GoldenCase[] = JSON.parse(await readFile("data/golden/golden.json", "utf8"));
const controls: Control[] = JSON.parse(await readFile("data/golden/judge-controls.json", "utf8"));

describe("verdict", () => {
  it("is read from JSON, also with text around it", () => {
    expect(parseVerdict(`Here: ${VERDICT}`)).toEqual({
      faithfulness: 1,
      answerRelevancy: 0.5,
      correctness: 0,
    });
  });

  it.each(["no json", '{"correctness": 1}', VERDICT.replace("0.5", "7")])("rejects %s", (text) => {
    expect(() => parseVerdict(text)).toThrow();
  });

  it("needs one request for three scores", async () => {
    const client = new PacedClient({ chat: async () => reply(VERDICT) }, NO_WAIT);
    const input = { question: "q", answer: "a", contexts: ["c"], expectedAnswer: "e" };
    await new SingleCallJudge(client, "test").score(input);
    expect(client.requests).toBe(1);
  });
});

describe("paced client", () => {
  const failing = (status: number, failures: number): ChatClient => {
    let calls = 0;
    return {
      chat: async () => {
        calls += 1;
        if (calls <= failures) {
          throw new LlmError("failed", true, status);
        }
        return reply("ok");
      },
    };
  };

  it("waits and tries again after a rate limit", async () => {
    const client = new PacedClient(failing(429, 2), NO_WAIT);
    expect((await client.chat({ messages: [] })).content).toBe("ok");
    expect(client.requests).toBe(3);
  });

  it("gives up after the last attempt and on other errors", async () => {
    await expect(
      new PacedClient(failing(429, 9), NO_WAIT).chat({ messages: [] }),
    ).rejects.toThrow();
    const client = new PacedClient(failing(500, 1), NO_WAIT);
    await expect(client.chat({ messages: [] })).rejects.toThrow();
    expect(client.requests).toBe(1);
  });
});

describe("control answers", () => {
  const constantJudge = (correctness: number): Judge => ({
    name: "constant",
    score: async () => ({ faithfulness: 1, answerRelevancy: 1, correctness }),
  });

  it.each([0, 1])("catch a judge that always says %d", async (correctness) => {
    const results = await gradeControls(constantJudge(correctness), controls, golden);
    expect(results.filter(({ recognised }) => recognised)).toHaveLength(5);
  });

  it("must belong to a golden case", async () => {
    const unknown = [{ caseId: "g99", answer: "x", correct: true }];
    await expect(gradeControls(constantJudge(1), unknown, golden)).rejects.toThrow("g99");
  });
});

it("keeps a pipe in an answer inside its table cell", () => {
  const scores = { faithfulness: 1, answerRelevancy: 1, correctness: 1 };
  const testCase = golden[0] as GoldenCase;
  const text = renderReport({
    createdAt: "2027-01-02T00:00:00.000Z",
    commit: null,
    answerModel: "small",
    judgeModel: "large",
    judgeRequests: 1,
    answers: [{ testCase, answer: "a | b", contexts: [], scores, heuristic: scores }],
    controls: [],
  });
  expect(text).toContain("a \\| b");
  expect(text).toContain("1 of 1");
});
