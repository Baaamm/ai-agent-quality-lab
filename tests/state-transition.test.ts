// State transition testing: every legal transition once, and the illegal ones that must not work.
import { beforeAll, describe, expect, it } from "vitest";
import { Session } from "../src/agent/conversation.js";
import { KillSwitch, KillSwitchEngagedError } from "../src/agent/killswitch.js";
import { SessionStore } from "../src/agent/session-store.js";
import { applyPatch, BASELINE_CONFIG } from "../src/config/system-config.js";
import { type Corpus, createOfflineBackends, prepareSystem } from "../src/eval/system.js";
import { loadCorpus } from "./helpers.js";

let corpus: Corpus;
beforeAll(async () => {
  corpus = await loadCorpus();
});

describe("kill switch: armed -> engaged -> armed", () => {
  const on = { enabled: true, maxTokensPerWindow: 100, maxViolations: 2 };

  it("starts armed and lets requests through", () => {
    const ks = new KillSwitch(on);
    expect(ks.isEngaged()).toBe(false);
    expect(() => ks.check()).not.toThrow();
  });

  it("armed -> engaged by hand, with a reason", () => {
    const ks = new KillSwitch(on);
    expect(ks.engage("operator")).toBe(true);
    expect(ks.isEngaged()).toBe(true);
    expect(ks.reason).toBe("operator");
  });

  it("armed -> engaged by the token budget", () => {
    const ks = new KillSwitch(on);
    ks.recordTokens(101);
    expect(ks.reason).toMatch(/token budget/);
  });

  it("armed -> engaged by repeated violations", () => {
    const ks = new KillSwitch(on);
    ks.recordViolation("a");
    ks.recordViolation("b");
    expect(ks.reason).toMatch(/blocked attacks/);
  });

  it("engaged blocks every request until reset", () => {
    const ks = new KillSwitch(on);
    ks.engage("x");
    expect(() => ks.check()).toThrow(KillSwitchEngagedError);
    expect(() => ks.check()).toThrow(KillSwitchEngagedError);
    ks.reset();
    expect(() => ks.check()).not.toThrow();
  });

  it("reset clears the counters, so the old budget does not trip it again", () => {
    const ks = new KillSwitch(on);
    ks.recordTokens(90);
    ks.engage("x");
    ks.reset();
    ks.recordTokens(90);
    expect(ks.isEngaged()).toBe(false);
  });

  it("illegal: a disabled kill switch cannot be engaged", () => {
    const ks = new KillSwitch({ ...on, enabled: false });
    expect(ks.engage("x")).toBe(false);
    expect(ks.isEngaged()).toBe(false);
  });

  it("engaging twice keeps the first state without error", () => {
    const ks = new KillSwitch(on);
    ks.engage("first");
    ks.engage("second");
    expect(ks.isEngaged()).toBe(true);
  });
});

describe("session: new -> active -> expired / evicted", () => {
  const make = async (maxSessions: number, idleMs: number) => {
    const system = await prepareSystem(
      createOfflineBackends(),
      corpus,
      applyPatch(BASELINE_CONFIG, { drift: { temperature: 0 }, conversation: { maxTurns: 4 } }),
    );
    let now = 0;
    const store = new SessionStore(
      () => new Session(system.createAgent().agent, system.config.conversation),
      { maxSessions, idleMs, now: () => now },
    );
    return { store, at: (t: number) => (now = t) };
  };

  it("new -> active: a known id returns the same session", async () => {
    const { store } = await make(5, 1000);
    expect(store.get("a")).toBe(store.get("a"));
    expect(store.size).toBe(1);
  });

  it("active -> active: use renews the idle timer", async () => {
    const { store, at } = await make(5, 1000);
    const a = store.get("a");
    at(900);
    store.get("a");
    at(1800);
    expect(store.get("a")).toBe(a);
  });

  it("active -> expired exactly after the idle time, not at it", async () => {
    const { store, at } = await make(5, 1000);
    const a = store.get("a");
    at(1000);
    expect(store.get("a")).toBe(a);
    at(2001);
    expect(store.get("a")).not.toBe(a);
  });

  it("active -> evicted when the store is full, oldest use first", async () => {
    const { store } = await make(2, 1000);
    const a = store.get("a");
    store.get("b");
    store.get("c");
    expect(store.size).toBe(2);
    expect(store.get("a")).not.toBe(a);
  });

  it("a store of size 1 keeps only the newest session", async () => {
    const { store } = await make(1, 1000);
    store.get("a");
    store.get("b");
    expect(store.size).toBe(1);
  });

  it("an expired session has lost its history", async () => {
    const { store, at } = await make(5, 1000);
    const s = store.get("a");
    await s.ask("Bis wann kann eine Reise kostenlos storniert werden?");
    expect(s.length).toBe(1);
    at(5000);
    expect(store.get("a").length).toBe(0);
  });
});
