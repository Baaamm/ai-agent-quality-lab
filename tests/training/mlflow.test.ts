import { describe, expect, it } from "vitest";
import { MlflowClient } from "../../src/training/mlflow.js";

describe("MlflowClient", () => {
  it("writes metrics into the given run", async () => {
    let seen: { url: string; body: unknown } | undefined;
    const fetchFn = (async (url: URL, init: RequestInit) => {
      seen = { url: url.toString(), body: JSON.parse(String(init.body)) };
      return new Response("{}");
    }) as unknown as typeof fetch;
    await new MlflowClient("http://mlflow:5000", fetchFn).logMetrics("run1", { acc: 0.9 });
    expect(seen?.url).toBe("http://mlflow:5000/api/2.0/mlflow/runs/log-batch");
    expect(seen?.body).toMatchObject({ run_id: "run1", metrics: [{ key: "acc", value: 0.9 }] });
  });

  it("fails loudly when MLflow refuses", async () => {
    const fetchFn = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
    await expect(new MlflowClient("http://x", fetchFn).logMetrics("r", { a: 1 })).rejects.toThrow(
      "500",
    );
  });
});
