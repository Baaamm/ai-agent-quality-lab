import { randomUUID } from "node:crypto";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { describe, expect, it } from "vitest";
import { Bot } from "../../src/travelbot/bot.js";
import { loadConfig } from "../../src/travelbot/config.js";
import { connectionFromUrl, openQueuedTurns, startTurnWorker } from "../../src/travelbot/queue.js";
import { postgresSessionLock } from "../../src/travelbot/session-lock.js";
import { PostgresStore } from "../../src/travelbot/store.js";
import type { TurnHandler } from "../../src/travelbot/turn.js";

// Runs only with a throwaway database and a throwaway Redis or Valkey.
const databaseUrl = process.env.TRAVELBOT_TEST_DATABASE_URL;
const queueUrl = process.env.TRAVELBOT_TEST_QUEUE_URL;
const config = loadConfig("tests/travelbot/fixtures/config.json", {});

describe("queue url", () => {
  it("reads host, port and password", () => {
    expect(connectionFromUrl("redis://:p%40ss@valkey:6380")).toEqual({
      host: "valkey",
      port: 6380,
      password: "p@ss",
    });
  });
});

describe.skipIf(!databaseUrl || !queueUrl)("queue and workers", () => {
  const openWorker = async (queueName: string) => {
    const store = await PostgresStore.open(databaseUrl as string);
    const saver = PostgresSaver.fromConnString(databaseUrl as string);
    await saver.setup();
    const lock = postgresSessionLock(databaseUrl as string, 2);
    const handler = lock.protect(new Bot(config, store, saver));
    const worker = startTurnWorker(queueUrl as string, handler, {
      concurrency: 2,
      name: queueName,
    });
    const close = async () => {
      await worker.close();
      await lock.close();
      await store.close();
      await saver.end();
    };
    return { close, store };
  };

  it("continues a session on another worker and books once", async () => {
    const queueName = `test-${randomUUID()}`;
    const api = await openQueuedTurns(queueUrl as string, queueName);
    const session = randomUUID();

    const first = await openWorker(queueName);
    const before = await first.store.bookingCount();
    const proposal = await api.send(session, "Book R5 for 1 person");
    await first.close();

    const second = await openWorker(queueName);
    const done = await api.send(session, "yes");

    expect(proposal.waitingForConfirmation).toBe(true);
    expect(done.path).toEqual(["confirm", "book"]);
    expect(await second.store.bookingCount()).toBe(before + 1);
    await second.close();
    await api.close();
  });

  it("runs the turns of one session one after another across lock holders", async () => {
    const session = randomUUID();
    let running = 0;
    let mostAtOnce = 0;
    const slow: TurnHandler = {
      send: async () => {
        running += 1;
        mostAtOnce = Math.max(mostAtOnce, running);
        await new Promise((resolve) => setTimeout(resolve, 100));
        running -= 1;
        return { reply: "", path: [], waitingForConfirmation: false };
      },
    };
    // Two locks stand for two pods.
    const locks = [1, 2].map(() => postgresSessionLock(databaseUrl as string, 1));

    await Promise.all(locks.map((lock) => lock.protect(slow).send(session, "hello")));

    expect(mostAtOnce).toBe(1);
    await Promise.all(locks.map((lock) => lock.close()));
  });

  it("does not run a message that the API has given up on", async () => {
    const queueName = `test-${randomUUID()}`;
    const api = await openQueuedTurns(queueUrl as string, queueName, 100);
    let calls = 0;

    await expect(api.send(randomUUID(), "yes")).rejects.toThrow();
    const worker = startTurnWorker(
      queueUrl as string,
      {
        send: async () => {
          calls += 1;
          return { reply: "", path: [], waitingForConfirmation: false };
        },
      },
      { concurrency: 1, name: queueName, timeoutMs: 100 },
    );
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(calls).toBe(0);
    await worker.close();
    await api.close();
  });
});
