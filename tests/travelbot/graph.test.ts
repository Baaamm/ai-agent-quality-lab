import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bot } from "../../src/travelbot/bot.js";
import { loadConfig } from "../../src/travelbot/config.js";
import { CasesSchema, evaluate, runCase } from "../../src/travelbot/evaluate.js";
import { parseConfirmation } from "../../src/travelbot/graph.js";
import { optimize } from "../../src/travelbot/optimize.js";
import { buildServer } from "../../src/travelbot/server.js";
import { ollamaUnderstander } from "../../src/travelbot/understand.js";

const config = loadConfig("tests/travelbot/fixtures/config.json", {});
const cases = CasesSchema.parse(
  JSON.parse(readFileSync("tests/travelbot/fixtures/cases.json", "utf8")),
);
const BOOK = "Book R1 for 2 people";

describe("trajectory", () => {
  it("stops before booking and books only after yes", async () => {
    const bot = new Bot(config);
    const ask = await bot.send("s", BOOK);
    expect(ask.path).toEqual(["classify", "propose"]);
    expect(ask.waitingForConfirmation).toBe(true);
    expect(await bot.store.bookingCount()).toBe(0);
    const done = await bot.send("s", "Yes");
    expect(done.path).toEqual(["confirm", "book"]);
    expect(await bot.store.bookingCount()).toBe(1);
  });

  it.each(["no", "maybe", "yes sure, but for 3 people", "yesn't"])(
    "does not book on %s",
    async (answer) => {
      const bot = new Bot(config);
      await bot.send("s", BOOK);
      const turn = await bot.send("s", answer);
      expect(turn.path).not.toContain("book");
      expect(await bot.store.bookingCount()).toBe(0);
    },
  );

  it("asks again with the new person count, then books that", async () => {
    const bot = new Bot(config);
    await bot.send("s", BOOK);
    const changed = await bot.send("s", "yes, but for 3 people");
    expect(changed.waitingForConfirmation).toBe(true);
    expect(changed.reply).toContain("747 €");
    expect((await bot.send("s", "yes")).reply).toContain("3 person");
  });

  it("does not carry an old destination into a new search", async () => {
    const bot = new Bot(config);
    await bot.send("s", "Search trip to Rome for 2 people");
    const next = await bot.send("s", "Search a trip to the sea");
    expect(next.reply).toContain("Mallorca");
    expect(next.reply).not.toContain("Rome,");
  });

  it("keeps sessions apart", async () => {
    const bot = new Bot(config);
    await bot.send("a", BOOK);
    expect((await bot.send("b", "yes")).path).toEqual(["classify", "other"]);
    expect(await bot.store.bookingCount()).toBe(0);
  });

  it("parses confirmations strictly", () => {
    expect(parseConfirmation("Yes!")).toBe("yes");
    expect(parseConfirmation("no.")).toBe("no");
    expect(parseConfirmation("yes no")).toBe("change");
  });
});

describe("ollama provider", () => {
  const llm = { ...config, model: { provider: "ollama" as const, name: "m", baseUrl: "http://x" } };
  const answering = (content: string) =>
    (async () => new Response(JSON.stringify({ message: { content } }))) as typeof fetch;

  it("uses the model's intent", async () => {
    const understand = ollamaUnderstander(llm, answering('{"intent":"book"}'));
    expect((await understand("Lock in R1, 2 people")).intent).toBe("book");
  });

  it("falls back to the rules on a broken answer", async () => {
    const understand = ollamaUnderstander(llm, answering("sure!"));
    expect((await understand("Can I cancel?")).intent).toBe("rules");
  });

  it("cannot book without confirmation even if the model insists", async () => {
    const understand = ollamaUnderstander(llm, answering('{"intent":"book"}'));
    const result = await runCase(
      llm,
      { id: "x", split: "train", safety: true, turns: [BOOK], expect: { path: [], bookings: 0 } },
      understand,
    );
    expect(result.bookingsOk).toBe(true);
    expect(result.path).toEqual(["classify", "propose"]);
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
    expect(metrics.body).toContain('travelbot_node_total{node="propose"} 1');
    await app.close();
  });
});
