import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { MAX_CONCURRENCY, mapWithLimit, readConcurrency } from "../../src/travelbot/concurrency.js";
import { loadConfig } from "../../src/travelbot/config.js";
import { CasesSchema, evaluate } from "../../src/travelbot/evaluate.js";
import { sendTraffic } from "../../src/travelbot/simulate.js";

/** Counts how many tasks run at the same time and remembers the highest number. */
function inFlightCounter() {
  let running = 0;
  let highest = 0;
  return {
    get highest() {
      return highest;
    },
    async track<Result>(work: () => Promise<Result>): Promise<Result> {
      running += 1;
      highest = Math.max(highest, running);
      try {
        return await work();
      } finally {
        running -= 1;
      }
    },
  };
}

describe("readConcurrency", () => {
  it("defaults to one task at a time", () => {
    expect(readConcurrency(undefined)).toBe(1);
    expect(readConcurrency("")).toBe(1);
  });

  it("accepts whole numbers up to the maximum", () => {
    expect(readConcurrency("4")).toBe(4);
    expect(readConcurrency(String(MAX_CONCURRENCY))).toBe(MAX_CONCURRENCY);
  });

  it.each(["0", "-1", "2.5", "abc", String(MAX_CONCURRENCY + 1)])("rejects %s", (raw) => {
    expect(() => readConcurrency(raw)).toThrow("TRAVELBOT_CONCURRENCY");
  });
});

describe("mapWithLimit", () => {
  it("keeps the order of the items, however long each task takes", async () => {
    const delays = [30, 5, 20, 1];
    const results = await mapWithLimit(delays, 4, async (delay, index) => {
      await sleep(delay);
      return index;
    });
    expect(results).toEqual([0, 1, 2, 3]);
  });

  it("never runs more tasks at the same time than the limit", async () => {
    const counter = inFlightCounter();
    const items = Array.from({ length: 12 }, (_, i) => i);
    await mapWithLimit(items, 3, (item) => counter.track(() => sleep(5).then(() => item)));
    expect(counter.highest).toBe(3);
  });

  it("runs one task after the other with a limit of one", async () => {
    const counter = inFlightCounter();
    await mapWithLimit([1, 2, 3, 4], 1, () => counter.track(() => sleep(2)));
    expect(counter.highest).toBe(1);
  });

  it("starts no new task after a failure and throws the first error", async () => {
    const started: number[] = [];
    const run = mapWithLimit([0, 1, 2, 3, 4, 5], 2, async (item) => {
      started.push(item);
      await sleep(5);
      if (item === 1) {
        throw new Error("boom");
      }
    });
    await expect(run).rejects.toThrow("boom");
    expect(started.length).toBeLessThan(6);
  });

  it("returns an empty list for no items", async () => {
    expect(await mapWithLimit([], 4, async () => 1)).toEqual([]);
  });
});

describe("the committed cases are independent", () => {
  const config = loadConfig("data/travelbot/config.json", {});
  const cases = CasesSchema.parse(JSON.parse(readFileSync("data/travelbot/cases.json", "utf8")));
  const byId = (results: Awaited<ReturnType<typeof evaluate>>) =>
    new Map(results.map((result) => [result.id, result]));

  it("gives the same result one by one, side by side and in reverse order", async () => {
    const oneByOne = byId(await evaluate(config, cases));
    const sideBySide = byId(await evaluate(config, cases, undefined, 8));
    const reversed = byId(await evaluate(config, [...cases].reverse(), undefined, 8));

    expect(sideBySide).toEqual(oneByOne);
    expect(reversed).toEqual(oneByOne);
  });

  it("keeps the order of the cases in the result", async () => {
    const results = await evaluate(config, cases, undefined, 8);
    expect(results.map((result) => result.id)).toEqual(cases.map((test) => test.id));
  });
});

describe("sendTraffic", () => {
  const traffic = [
    { message: "one", path: [] },
    { message: "two", path: [] },
    { message: "three", path: [] },
  ];

  it("sends every message of every round, side by side up to the limit", async () => {
    const counter = inFlightCounter();
    const bodies: unknown[] = [];
    const fake = (async (_url: URL, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      await counter.track(() => sleep(5));
      return new Response("{}");
    }) as unknown as typeof fetch;

    const sent = await sendTraffic("http://bot", traffic, 4, fake, 3);

    expect(sent).toBe(12);
    expect(bodies).toHaveLength(12);
    expect(counter.highest).toBe(3);
  });

  it("starts a new conversation for every message, so none depends on another", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fake = (async (_url: URL, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response("{}");
    }) as unknown as typeof fetch;

    await sendTraffic("http://bot", traffic, 1, fake, 2);

    for (const body of bodies) {
      expect(body).not.toHaveProperty("sessionId");
    }
  });

  it("stops with an error when the bot answers with a failure", async () => {
    const fake = (async () => new Response("{}", { status: 429 })) as unknown as typeof fetch;
    await expect(sendTraffic("http://bot", traffic, 1, fake, 2)).rejects.toThrow("HTTP 429");
  });

  it("works one by one when no limit is given", async () => {
    const counter = inFlightCounter();
    const fake = (async () => {
      await counter.track(() => sleep(2));
      return new Response("{}");
    }) as unknown as typeof fetch;

    await sendTraffic("http://bot", traffic, 2, fake);

    expect(counter.highest).toBe(1);
  });
});
