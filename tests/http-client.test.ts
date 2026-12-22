import { describe, expect, it, vi } from "vitest";
import { HttpLlmClient } from "../src/llm/http-client.js";

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("HttpLlmClient", () => {
  it("sends bearer auth and parses content, usage and tool calls", async () => {
    const fetchImpl = vi.fn(async () =>
      ok({
        model: "m",
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "c1",
                  function: {
                    name: "get_complaint_status",
                    arguments: '{"complaintId":"REK-1001"}',
                  },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 3 },
      }),
    ) as unknown as typeof fetch;
    const client = new HttpLlmClient({
      baseUrl: "http://llm/v1/",
      apiKey: "k",
      model: "m",
      fetchImpl,
    });
    const res = await client.chat({ messages: [{ role: "user", content: "hi" }] });

    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://llm/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer k");
    expect(res.toolCalls[0]?.arguments).toEqual({ complaintId: "REK-1001" });
    expect(res.usage).toEqual({ promptTokens: 10, completionTokens: 3 });
  });

  it("keeps unparsable tool arguments as raw text instead of throwing", async () => {
    const fetchImpl = vi.fn(async () =>
      ok({
        choices: [
          {
            message: {
              content: "",
              tool_calls: [{ function: { name: "t", arguments: "{broken" } }],
            },
          },
        ],
      }),
    ) as unknown as typeof fetch;
    const res = await new HttpLlmClient({ baseUrl: "http://x", model: "m", fetchImpl }).chat({
      messages: [],
    });
    expect(res.toolCalls[0]?.arguments).toBeUndefined();
    expect(res.toolCalls[0]?.rawArguments).toBe("{broken");
  });

  it("retries on 5xx and then succeeds", async () => {
    let n = 0;
    const fetchImpl = vi.fn(async () =>
      ++n < 3
        ? new Response("boom", { status: 503 })
        : ok({ choices: [{ message: { content: "ok" } }] }),
    ) as unknown as typeof fetch;
    const res = await new HttpLlmClient({
      baseUrl: "http://x",
      model: "m",
      fetchImpl,
      maxRetries: 2,
    }).chat({ messages: [] });
    expect(res.content).toBe("ok");
    expect(n).toBe(3);
  });

  it("does not retry client errors", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("bad", { status: 400 }),
    ) as unknown as typeof fetch;
    await expect(
      new HttpLlmClient({ baseUrl: "http://x", model: "m", fetchImpl }).chat({ messages: [] }),
    ).rejects.toThrow(/400/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
