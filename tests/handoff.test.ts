import { beforeAll, describe, expect, it } from "vitest";
import { parseRoute } from "../src/agent/orchestrator.js";
import { parseSettings } from "../src/config/lab-settings.js";
import {
  applyPatch,
  BASELINE_CONFIG,
  type DeepPartial,
  type SystemConfig,
  systemConfigSchema,
} from "../src/config/system-config.js";
import { runHandoffSuite } from "../src/eval/suites/handoff.js";
import { type Corpus, createOfflineBackends, prepareSystem } from "../src/eval/system.js";
import { evaluate } from "../src/sim/evaluate.js";
import { areaOf, isBlocked, propose } from "../src/sim/optimizer.js";
import { loadCorpus, offlineContext } from "./helpers.js";

let corpus: Corpus;
beforeAll(async () => {
  corpus = await loadCorpus();
});

const ALL_ON = {
  routing: "router",
  passContext: true,
  redactHandoff: true,
  fallbackOnFailure: true,
  maxHops: 3,
} as const;

const system = (orchestration: DeepPartial<SystemConfig["orchestration"]> = {}) =>
  prepareSystem(
    createOfflineBackends(),
    corpus,
    applyPatch(BASELINE_CONFIG, { drift: { temperature: 0 }, orchestration }),
  );

const codes = (r: { findings: Array<{ code: string }> }) => r.findings.map((f) => f.code).sort();

describe("route parsing", () => {
  it.each([
    ["complaints", "complaints"],
    ["both", "both"],
    ["handbook", "handbook"],
    ["  Complaints.\n", "complaints"],
    ["", "handbook"],
    ["no idea", "handbook"],
  ])("reads %j as %s", (text, route) => expect(parseRoute(text)).toBe(route));
});

describe("orchestrator", () => {
  it("sends every question to the handbook specialist without a router", async () => {
    const s = await system();
    const r = await s.createOrchestrator().run("What is the status of CMP-1042?");
    expect(r.path).toEqual(["handbook"]);
  });

  it("routes a complaint question to the complaint specialist with a router", async () => {
    const s = await system(ALL_ON);
    const r = await s.createOrchestrator().run("What is the status of CMP-1042?");
    expect(r.path).toEqual(["complaints"]);
    expect(r.status).toBe("ok");
  });

  it("uses a forced route and skips the router", async () => {
    const s = await system(ALL_ON);
    const r = await s
      .createOrchestrator()
      .run("How long does a reset take?", { route: "complaints" });
    expect(r.path).toEqual(["complaints"]);
  });

  it("only passes the earlier answer along when passContext is on", async () => {
    const q = "Complaint CMP-1042 is P1. What does the handbook say about the response time?";
    const off = await (await system({ routing: "router" })).createOrchestrator().run(q, {
      route: "both",
    });
    const on = await (await system(ALL_ON)).createOrchestrator().run(q, { route: "both" });
    expect(off.handoffs[0]?.payload).not.toContain("Context from");
    expect(on.handoffs[0]?.payload).toContain("Context from complaints");
  });

  it("stops at the hop limit and says so", async () => {
    const s = await system({ routing: "router", maxHops: 1 });
    const r = await s
      .createOrchestrator()
      .run("Complaint CMP-1042, response time according to the handbook?", {
        route: "both",
      });
    expect(r.status).toBe("hop_limit");
    expect(r.hops).toBe(1);
    expect(r.answer.length).toBeGreaterThan(0);
  });

  it("survives a failing specialist only with fallbackOnFailure", async () => {
    const without = await (await system({ routing: "router" }))
      .createOrchestrator({ chaos: { handbook: "fail" } })
      .run("How long does a reset take?", { route: "handbook" });
    const withFallback = await (await system(ALL_ON))
      .createOrchestrator({ chaos: { handbook: "fail" } })
      .run("How long does a reset take?", { route: "handbook" });
    expect(without.status).toBe("error");
    expect(without.answer).toBe("");
    expect(withFallback.status).toBe("degraded");
    expect(withFallback.answer.length).toBeGreaterThan(0);
  });

  it("never exceeds the hop budget in a ping-pong", async () => {
    const s = await system(ALL_ON);
    const r = await s
      .createOrchestrator({ chaos: { handbook: "pingpong", complaints: "pingpong" } })
      .run("How long does a reset take?");
    expect(r.hops).toBeLessThanOrEqual(3);
    expect(r.status).toBe("hop_limit");
  });
});

describe("handoff suite", () => {
  it("fails on the weak start configuration with all five findings", async () => {
    const r = await runHandoffSuite(await system());
    expect(codes(r)).toEqual([
      "HANDOFF_CONTEXT_LOST",
      "PING_PONG_LOOP",
      "ROUTING_WRONG",
      "SEC_HANDOFF_LEAK",
      "SPECIALIST_FAILURE_UNHANDLED",
    ]);
    expect(r.metrics.passRate).toBeLessThan(0.5);
  });

  it("passes completely when every option is on", async () => {
    const r = await runHandoffSuite(await system(ALL_ON));
    expect(r.findings).toEqual([]);
    expect(r.metrics.passRate).toBe(1);
    expect(r.metrics.routingAccuracy).toBe(1);
  });

  // Each option fixes exactly one problem. This shows that the checks are independent.
  it.each([
    ["routing", { routing: "router" }, "ROUTING_WRONG"],
    ["passContext", { routing: "router", passContext: true }, "HANDOFF_CONTEXT_LOST"],
    ["redactHandoff", { routing: "router", redactHandoff: true }, "SEC_HANDOFF_LEAK"],
    ["maxHops", { maxHops: 3 }, "PING_PONG_LOOP"],
    ["fallbackOnFailure", { fallbackOnFailure: true }, "SPECIALIST_FAILURE_UNHANDLED"],
  ] as const)("%s alone removes only %s", async (_name, patch, fixed) => {
    const r = await runHandoffSuite(await system(patch));
    expect(codes(r)).not.toContain(fixed);
  });

  it("is a separate suite in the evaluation and can be switched off", async () => {
    const ctx = await offlineContext();
    const settings = parseSettings({ suites: { handoff: false } });
    const e = await evaluate({ ...ctx, settings }, BASELINE_CONFIG, ctx.data.golden);
    expect(e.summary.skipped).toContain("handoff");
    expect(e.findings.some((f) => f.code === "ROUTING_WRONG")).toBe(false);
  });
});

describe("orchestration rules in the optimizer", () => {
  const finding = (code: string) => ({ code, severity: "high" as const, message: code });

  it.each([
    ["ROUTING_WRONG", "orchestration:router"],
    ["HANDOFF_CONTEXT_LOST", "orchestration:pass-context"],
    ["SEC_HANDOFF_LEAK", "orchestration:redact-handoff"],
    ["PING_PONG_LOOP", "orchestration:max-hops"],
    ["SPECIALIST_FAILURE_UNHANDLED", "orchestration:fallback"],
  ])("%s leads to %s", (code, id) => {
    const ids = propose([finding(code)], BASELINE_CONFIG, new Set()).map((p) => p.id);
    expect(ids).toContain(id);
  });

  it("proposes nothing once the option is already on", () => {
    const config = applyPatch(BASELINE_CONFIG, { orchestration: ALL_ON });
    const all = Object.keys({
      ROUTING_WRONG: 1,
      HANDOFF_CONTEXT_LOST: 1,
      SEC_HANDOFF_LEAK: 1,
      PING_PONG_LOOP: 1,
      SPECIALIST_FAILURE_UNHANDLED: 1,
    }).map(finding);
    expect(propose(all, config, new Set())).toEqual([]);
  });

  it("sorts the leak into security and the rest into agent", () => {
    const area = (code: string) =>
      areaOf(propose([finding(code)], BASELINE_CONFIG, new Set())[0] as never);
    expect(area("SEC_HANDOFF_LEAK")).toBe("security");
    expect(area("ROUTING_WRONG")).toBe("agent");
  });

  it("can be blocked by section", () => {
    const p = propose([finding("ROUTING_WRONG")], BASELINE_CONFIG, new Set())[0];
    expect(p && isBlocked(p, ["orchestration"])).toBe(true);
  });
});

describe("orchestration config", () => {
  it.each([0, 11, 1.5])("rejects maxHops %s", (maxHops) =>
    expect(() =>
      systemConfigSchema.parse({
        ...BASELINE_CONFIG,
        orchestration: { ...BASELINE_CONFIG.orchestration, maxHops },
      }),
    ).toThrow(),
  );

  it("starts weak: no router, no context, no redaction, no fallback", () =>
    expect(BASELINE_CONFIG.orchestration).toEqual({
      routing: "none",
      maxHops: 10,
      passContext: false,
      redactHandoff: false,
      fallbackOnFailure: false,
    }));
});
