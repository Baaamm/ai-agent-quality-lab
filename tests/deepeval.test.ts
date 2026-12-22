import { describe, expect, it, vi } from "vitest";
import { DeepEvalClient } from "../src/eval/deepeval.js";

describe("DeepEvalClient", () => {
  it("averages per-metric scores, skips nulls and prefixes metric names", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            results: [
              { id: "a", scores: { faithfulness: 1, correctness: null } },
              { id: "b", scores: { faithfulness: 0.5, correctness: 0.8 } },
            ],
          }),
        ),
    ) as unknown as typeof fetch;
    const scores = await new DeepEvalClient("http://sidecar:8000/", fetchImpl).evaluate([]);
    expect(scores).toEqual({ "deepeval.faithfulness": 0.75, "deepeval.correctness": 0.8 });
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe(
      "http://sidecar:8000/evaluate",
    );
  });

  it("fails loudly on a non-200 answer", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("x", { status: 500 }),
    ) as unknown as typeof fetch;
    await expect(new DeepEvalClient("http://s", fetchImpl).evaluate([])).rejects.toThrow(/500/);
  });
});
