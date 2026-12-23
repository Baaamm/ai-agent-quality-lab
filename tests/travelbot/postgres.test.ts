import { randomUUID } from "node:crypto";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { describe, expect, it } from "vitest";
import { Bot } from "../../src/travelbot/bot.js";
import { loadConfig } from "../../src/travelbot/config.js";
import { PostgresStore } from "../../src/travelbot/store.js";

// Runs only with a throwaway database, for example TRAVELBOT_TEST_DATABASE_URL=postgres://...
const url = process.env.TRAVELBOT_TEST_DATABASE_URL;
const config = loadConfig("tests/travelbot/fixtures/config.json", {});

describe.skipIf(!url)("postgres", () => {
  it("resumes a confirmation after a restart and books once", async () => {
    const session = randomUUID();
    const open = async () => {
      const store = await PostgresStore.open(url as string);
      const saver = PostgresSaver.fromConnString(url as string);
      await saver.setup();
      return { bot: new Bot(config, store, saver), store, saver };
    };
    const first = await open();
    const before = await first.store.bookingCount();
    await first.bot.send(session, "Book R5 for 1 person");
    await first.store.close();
    await first.saver.end();

    const second = await open();
    const done = await second.bot.send(session, "yes");
    expect(done.path).toEqual(["confirm", "book"]);
    expect(await second.store.bookingCount()).toBe(before + 1);
    await second.store.close();
    await second.saver.end();
  });

  it("takes seats once for the same key, also in parallel", async () => {
    const store = await PostgresStore.open(url as string);
    const seats = async () => (await store.trips()).find((t) => t.id === "R3")?.seats ?? 0;
    const before = await seats();
    const key = randomUUID();
    const [a, b] = await Promise.all([store.book(key, "R3", 1), store.book(key, "R3", 1)]);
    expect(a?.id).toBe(b?.id);
    expect(await seats()).toBe(before - 1);
    expect(await store.book(randomUUID(), "R3", 999)).toBeUndefined();
    await store.close();
  });
});
