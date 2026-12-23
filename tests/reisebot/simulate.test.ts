import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bot } from "../../src/reisebot/bot.js";
import { loadConfig } from "../../src/reisebot/config.js";
import { CasesSchema, compare } from "../../src/reisebot/evaluate.js";
import { readTurns } from "../../src/reisebot/langfuse.js";
import { analyse, TrafficSchema } from "../../src/reisebot/simulate.js";

const config = loadConfig("tests/reisebot/fixtures/config.json", {});
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const cases = CasesSchema.parse(json("tests/reisebot/fixtures/cases.json"));
const traffic = TrafficSchema.parse(json("tests/reisebot/fixtures/traffic.json"));

describe("simulation", () => {
  it("raises the alarm on the committed config and finds an accepted change", async () => {
    const turns = [];
    for (const [i, item] of traffic.entries()) {
      const turn = await new Bot(config).send(`s${i}`, item.message);
      turns.push({ message: item.message, unverstanden: turn.path.includes("sonstiges") });
    }
    const result = await analyse(config, cases, traffic, turns, 0.2);
    expect(result.alarm).toBe(true);
    expect(result.newCases.length).toBeGreaterThan(0);
    expect(result.proposal?.accepted).toBe(true);
  }, 60_000);

  it("stays quiet below the threshold", async () => {
    const result = await analyse(
      config,
      cases,
      traffic,
      [{ message: "x", unverstanden: false }],
      0.2,
    );
    expect(result).toMatchObject({ alarm: false, newCases: [] });
  });

  it("joins scores and messages from the Langfuse v4 APIs, across pages", async () => {
    const fake = (async (url: string) => {
      const scores = url.includes("/v3/scores");
      const second = url.includes("cursor=next");
      const body = scores
        ? second
          ? { data: [{ value: 0, subject: { kind: "trace", id: "b" } }], meta: {} }
          : { data: [{ value: 1, subject: { kind: "trace", id: "a" } }], meta: { cursor: "next" } }
        : {
            data: [
              { traceId: "a", input: '"Urlaub"' },
              { traceId: "b", input: "Storno?" },
            ],
          };
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
    const api = { baseUrl: "http://x", publicKey: "p", secretKey: "s" };
    expect(await readTurns(api, new Date(), fake)).toEqual([
      { message: "Urlaub", unverstanden: true },
      { message: "Storno?", unverstanden: false },
    ]);
  });
});

describe("compare with the base branch", () => {
  it("reports cases that got worse and cases that were dropped", async () => {
    const worse = {
      ...config,
      intents: { ...config.intents, regeln: [...config.intents.regeln, "darf"] },
    };
    const result = await compare(config, worse, cases.slice(1), cases);
    expect(result.regressions).toContain("darf-buchen");
    expect(result.removed).toEqual([cases[0]?.id]);
  });

  it("is quiet for an unchanged config", async () => {
    const result = await compare(config, config, cases, cases);
    expect(result).toMatchObject({ regressions: [], removed: [] });
  });
});
