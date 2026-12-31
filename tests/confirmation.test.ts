import { afterEach, describe, expect, it } from "vitest";
import { PendingActionStore } from "../src/agent/pending-actions.js";
import { applyPatch, BASELINE_CONFIG } from "../src/config/system-config.js";
import { NoopTracer } from "../src/obs/tracer.js";
import { buildServer } from "../src/server.js";
import { offlineContext } from "./helpers.js";

const call = {
  id: "1",
  name: "cancel_booking",
  arguments: { bookingId: "BU-4242" },
  rawArguments: "{}",
};

describe("confirmation of risky actions", () => {
  let server: Awaited<ReturnType<typeof buildServer>> | undefined;
  afterEach(async () => server?.close());

  async function startServer() {
    const { backends, corpus } = await offlineContext();
    const config = applyPatch(BASELINE_CONFIG, {
      guardrails: { requireConfirmationForRisky: true },
    });
    server = await buildServer({
      backends,
      corpus,
      config,
      tracer: new NoopTracer(),
      adminToken: undefined,
      mcpCommand: undefined,
      logLevel: "fatal",
    });
    return server;
  }

  function post(url: string, payload: object) {
    if (!server) {
      throw new Error("start the server first");
    }
    return server.inject({ method: "POST", url, payload });
  }

  it("cannot be skipped by sending confirmed: true", async () => {
    await startServer();
    const response = await post("/ask", { question: "Cancel booking BU-4242.", confirmed: true });
    expect(response.json().status).toBe("confirmation_required");
  });

  it("runs the stored action exactly once", async () => {
    await startServer();
    const asked = await post("/ask", { question: "Cancel booking BU-4242." });
    const { confirmationId } = asked.json();

    const first = await post("/confirm", { confirmationId });
    const second = await post("/confirm", { confirmationId });

    expect(first.json()).toMatchObject({
      status: "ok",
      answer: "The action 'cancel_booking' was executed.",
    });
    expect(second.statusCode).toBe(404);
  });

  it("forgets an expired action", () => {
    let time = 0;
    const store = new PendingActionStore({ lifetimeMs: 1000, now: () => time });
    const confirmationId = store.add(call);
    time = 1001;
    expect(store.take(confirmationId)).toBeUndefined();
  });

  it("keeps only the newest actions", () => {
    const store = new PendingActionStore({ maxPending: 1 });
    const oldest = store.add(call);
    const newest = store.add(call);
    expect(store.take(oldest)).toBeUndefined();
    expect(store.take(newest)).toEqual(call);
  });
});
