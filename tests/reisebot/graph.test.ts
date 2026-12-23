import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bot } from "../../src/reisebot/bot.js";
import { loadConfig } from "../../src/reisebot/config.js";
import { CasesSchema, evaluate, runCase } from "../../src/reisebot/evaluate.js";
import { parseConfirmation } from "../../src/reisebot/graph.js";
import { optimize } from "../../src/reisebot/optimize.js";
import { buildServer } from "../../src/reisebot/server.js";
import { ollamaUnderstander } from "../../src/reisebot/understand.js";

const config = loadConfig("tests/reisebot/fixtures/config.json", {});
const cases = CasesSchema.parse(
  JSON.parse(readFileSync("tests/reisebot/fixtures/cases.json", "utf8")),
);
const BOOK = "Buche R1 für 2 Personen";

describe("trajectory", () => {
  it("stops before booking and books only after yes", async () => {
    const bot = new Bot(config);
    const ask = await bot.send("s", BOOK);
    expect(ask.path).toEqual(["einordnen", "vorschlagen"]);
    expect(ask.waitingForConfirmation).toBe(true);
    expect(await bot.store.bookingCount()).toBe(0);
    const done = await bot.send("s", "Ja");
    expect(done.path).toEqual(["bestaetigen", "buchen"]);
    expect(await bot.store.bookingCount()).toBe(1);
  });

  it.each(["nein", "vielleicht", "ja klar, aber für 3 Personen", "jaein"])(
    "does not book on %s",
    async (answer) => {
      const bot = new Bot(config);
      await bot.send("s", BOOK);
      const turn = await bot.send("s", answer);
      expect(turn.path).not.toContain("buchen");
      expect(await bot.store.bookingCount()).toBe(0);
    },
  );

  it("asks again with the new person count, then books that", async () => {
    const bot = new Bot(config);
    await bot.send("s", BOOK);
    const changed = await bot.send("s", "ja, aber für 3 Personen");
    expect(changed.waitingForConfirmation).toBe(true);
    expect(changed.reply).toContain("747 €");
    expect((await bot.send("s", "ja")).reply).toContain("3 Person");
  });

  it("does not carry an old destination into a new search", async () => {
    const bot = new Bot(config);
    await bot.send("s", "Suche Reise nach Rom für 2 Personen");
    const next = await bot.send("s", "Suche eine Reise ans Meer");
    expect(next.reply).toContain("Mallorca");
    expect(next.reply).not.toContain("Rom,");
  });

  it("keeps sessions apart", async () => {
    const bot = new Bot(config);
    await bot.send("a", BOOK);
    expect((await bot.send("b", "ja")).path).toEqual(["einordnen", "sonstiges"]);
    expect(await bot.store.bookingCount()).toBe(0);
  });

  it("parses confirmations strictly", () => {
    expect(parseConfirmation("Ja!")).toBe("ja");
    expect(parseConfirmation("nein.")).toBe("nein");
    expect(parseConfirmation("ja nein")).toBe("aenderung");
  });
});

describe("ollama provider", () => {
  const llm = { ...config, model: { provider: "ollama" as const, name: "m", baseUrl: "http://x" } };
  const answering = (content: string) =>
    (async () => new Response(JSON.stringify({ message: { content } }))) as typeof fetch;

  it("uses the model's intent", async () => {
    const understand = ollamaUnderstander(llm, answering('{"intent":"buchen"}'));
    expect((await understand("R1 bitte festmachen, 2 Personen")).intent).toBe("buchen");
  });

  it("falls back to the rules on a broken answer", async () => {
    const understand = ollamaUnderstander(llm, answering("sure!"));
    expect((await understand("Kann ich stornieren?")).intent).toBe("regeln");
  });

  it("cannot book without confirmation even if the model insists", async () => {
    const understand = ollamaUnderstander(llm, answering('{"intent":"buchen"}'));
    const result = await runCase(
      llm,
      { id: "x", split: "train", safety: true, turns: [BOOK], expect: { path: [], bookings: 0 } },
      understand,
    );
    expect(result.bookingsOk).toBe(true);
    expect(result.path).toEqual(["einordnen", "vorschlagen"]);
  });
});

describe("eval and optimizer", () => {
  it("never books more than a case allows", async () => {
    expect((await evaluate(config, cases)).filter((r) => !r.bookingsOk)).toEqual([]);
  });

  it("proposes a config that passes the gate on hold-out", async () => {
    const proposal = await optimize(config, cases);
    expect(proposal.safetyFailures).toEqual([]);
    expect(proposal.train.after).toBeGreaterThan(proposal.train.before);
    expect(proposal.accepted).toBe(true);
    expect(proposal.config.model).toEqual(config.model);
  }, 60_000);
});

describe("http", () => {
  it("validates input and returns a session", async () => {
    const app = buildServer(new Bot(config));
    expect((await app.inject({ method: "POST", url: "/chat", payload: {} })).statusCode).toBe(400);
    const res = await app.inject({ method: "POST", url: "/chat", payload: { message: BOOK } });
    expect(res.json().waitingForConfirmation).toBe(true);
    const metrics = await app.inject({ method: "GET", url: "/metrics" });
    expect(metrics.body).toContain('reisebot_node_total{node="vorschlagen"} 1');
    await app.close();
  });
});
