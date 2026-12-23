import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bot } from "../../src/travelbot/bot.js";
import { loadConfig } from "../../src/travelbot/config.js";
import { CasesSchema, compare } from "../../src/travelbot/evaluate.js";
import { readTurns } from "../../src/travelbot/langfuse.js";
import { analyse, TrafficSchema } from "../../src/travelbot/simulate.js";

const config = loadConfig("tests/travelbot/fixtures/config.json", {});
const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const cases = CasesSchema.parse(json("tests/travelbot/fixtures/cases.json"));
const traffic = TrafficSchema.parse(json("tests/travelbot/fixtures/traffic.json"));

describe("simulation", () => {
  it("raises the alarm on the committed config and finds an accepted change", async () => {
    const turns = [];
    for (const [i, item] of traffic.entries()) {
      const turn = await new Bot(config).send(`s${i}`, item.message);
      turns.push({ message: item.message, notUnderstood: turn.path.includes("other") });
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
      [{ message: "x", notUnderstood: false }],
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
              { traceId: "a", input: '"Holiday"' },
              { traceId: "b", input: "Cancel?" },
            ],
          };
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
    const api = { baseUrl: "http://x", publicKey: "p", secretKey: "s" };
    expect(await readTurns(api, new Date(), fake)).toEqual([
      { message: "Holiday", notUnderstood: true },
      { message: "Cancel?", notUnderstood: false },
    ]);
  });
});

describe("compare with the base branch", () => {
  it("reports cases that got worse and cases that were dropped", async () => {
    const worse = {
      ...config,
      intents: { ...config.intents, rules: [...config.intents.rules, "may"] },
    };
    const result = await compare(config, worse, cases.slice(1), cases);
    expect(result.regressions).toContain("may-book");
    expect(result.removed).toEqual([cases[0]?.id]);
  });

  it("is quiet for an unchanged config", async () => {
    const result = await compare(config, config, cases, cases);
    expect(result).toMatchObject({ regressions: [], removed: [] });
  });
});
