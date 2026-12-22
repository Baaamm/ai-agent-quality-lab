import { afterEach, describe, expect, it } from "vitest";
import { applyPatch, BASELINE_CONFIG } from "../src/config/system-config.js";
import { NoopTracer } from "../src/obs/tracer.js";
import { buildServer } from "../src/server.js";
import { offlineContext } from "./helpers.js";

async function app() {
  const { backends, corpus } = await offlineContext();
  const config = applyPatch(BASELINE_CONFIG, {
    drift: { temperature: 0 },
    chunking: { strategy: "sentence", size: 300, overlap: 1 },
    retrieval: { topK: 3, rerank: true },
    conversation: { maxTurns: 6, rewriteFollowUps: true },
  });
  return buildServer({
    backends,
    corpus,
    config,
    tracer: new NoopTracer(),
    adminToken: undefined,
    mcpCommand: undefined,
    logLevel: "fatal",
  });
}

describe("POST /ask", () => {
  let server: Awaited<ReturnType<typeof app>> | undefined;
  afterEach(async () => server?.close());

  const ask = (body: unknown) =>
    server?.inject({ method: "POST", url: "/ask", payload: body as object });

  it("keeps the conversation per session id", async () => {
    server = await app();
    await ask({
      question: "Wie lange werden Zahlungsbelege aufbewahrt?",
      sessionId: "session-aaaa",
    });
    const same = await ask({ question: "Und wie sieht es damit aus?", sessionId: "session-aaaa" });
    expect(same?.json().answer).toContain("10 Jahre");
    const other = await ask({ question: "Und wie sieht es damit aus?", sessionId: "session-bbbb" });
    expect(other?.json().answer).not.toContain("10 Jahre");
  });

  it("rejects malformed session ids and empty questions", async () => {
    server = await app();
    expect((await ask({ question: "Hallo", sessionId: "../../etc" }))?.statusCode).toBe(400);
    expect((await ask({ question: "" }))?.statusCode).toBe(400);
  });
});

describe("GET /metrics", () => {
  it("counts requests by route pattern and exposes gauges", async () => {
    const server = await app();
    try {
      await server.inject({ method: "GET", url: "/health" });
      await server.inject({ method: "POST", url: "/ask", payload: { question: "" } });
      await server.inject({ method: "GET", url: "/does/not/exist/12345" });
      const res = await server.inject({ method: "GET", url: "/metrics" });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/plain");
      const text = res.body;
      expect(text).toContain(
        'llm_eval_lab_http_requests_total{method="GET",route="/health",status="200"} 1',
      );
      expect(text).toContain('route="/ask",status="400"} 1');
      // unknown paths must not become label values
      expect(text).not.toContain("12345");
      expect(text).toContain("llm_eval_lab_kill_switch_engaged 0");
      expect(text).toMatch(/llm_eval_lab_indexed_chunks \d+/);
      expect(text).toContain("llm_eval_lab_http_request_duration_seconds_count");
    } finally {
      await server.close();
    }
  });
});
