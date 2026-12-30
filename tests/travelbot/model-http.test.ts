import { describe, expect, it } from "vitest";
import { createGroqChat, formatGroqStats, groqStats } from "../../src/travelbot/model-http.js";

const completion = {
  choices: [{ message: "hi" }],
  usage: { prompt_tokens: 120, completion_tokens: 8 },
};

describe("Groq request counting", () => {
  it("counts every request, the rate limited ones, tokens and what is left today", async () => {
    const answers = [
      new Response("{}", { status: 429 }),
      new Response(JSON.stringify(completion), {
        headers: { "x-ratelimit-remaining-requests": "97" },
      }),
    ];
    const chat = createGroqChat({
      baseUrl: "http://groq.test/openai/v1",
      apiKey: "test-key",
      fetchFn: (async () => answers.shift() as Response) as typeof fetch,
      wait: async () => {},
    });
    const before = { ...groqStats };

    await chat({});

    expect(groqStats.requests - before.requests).toBe(2);
    expect(groqStats.rateLimited - before.rateLimited).toBe(1);
    expect(groqStats.promptTokens - before.promptTokens).toBe(120);
    expect(groqStats.completionTokens - before.completionTokens).toBe(8);
    expect(formatGroqStats()).toContain("requests left today 97");
  });
});
