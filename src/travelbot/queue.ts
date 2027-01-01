import { Queue, QueueEvents, Worker } from "bullmq";
import { log } from "../obs/log.js";
import type { Turn } from "./bot.js";
import type { TurnHandler } from "./turn.js";

/** KEDA watches the Redis lists of this queue, see deploy/helm/travelbot/templates/queue-keda.yaml. */
export const QUEUE_NAME = "chat";
/** How long the API waits for a worker. A scale from zero must fit in. */
export const TURN_TIMEOUT_MS = 60_000;

interface TurnJob {
  sessionId: string;
  message: string;
}

export function connectionFromUrl(queueUrl: string) {
  const url = new URL(queueUrl);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
  };
}

export interface QueuedTurns extends TurnHandler {
  close(): Promise<void>;
}

/** The API side: puts the message in the queue and waits for the answer of a worker. */
export async function openQueuedTurns(
  queueUrl: string,
  name: string = QUEUE_NAME,
  timeoutMs: number = TURN_TIMEOUT_MS,
): Promise<QueuedTurns> {
  const connection = connectionFromUrl(queueUrl);
  // Fail a request quickly while the queue is down, instead of letting the customer wait.
  const queue = new Queue<TurnJob, Turn>(name, {
    connection: { ...connection, maxRetriesPerRequest: 1 },
  });
  const events = new QueueEvents(name, { connection });
  // Without a listener an "error" event would end the process. The client reconnects by itself.
  const report = (error: Error) => log.error("queue connection", { error: error.message });
  queue.on("error", report);
  events.on("error", report);
  await events.waitUntilReady();
  return {
    send: async (sessionId, message) => {
      const job = await queue.add(
        "turn",
        { sessionId, message },
        // No automatic retry: the customer sees the error and decides. Finished jobs hold
        // message texts, so they are removed soon.
        { attempts: 1, removeOnComplete: { age: 60 }, removeOnFail: { age: 600 } },
      );
      return job.waitUntilFinished(events, timeoutMs);
    },
    close: async () => {
      await events.close();
      await queue.close();
    },
  };
}

export interface WorkerOptions {
  concurrency: number;
  name?: string;
  timeoutMs?: number;
}

/** The worker side: takes messages from the queue and lets the bot answer them. */
export function startTurnWorker(
  queueUrl: string,
  handler: TurnHandler,
  { concurrency, name = QUEUE_NAME, timeoutMs = TURN_TIMEOUT_MS }: WorkerOptions,
): Worker<TurnJob, Turn> {
  const worker = new Worker<TurnJob, Turn>(
    name,
    async (job) => {
      const { sessionId, message } = job.data;
      // The API has given up on this message. Running it now could act without an answer.
      if (Date.now() - job.timestamp > timeoutMs) {
        throw new Error("message expired in the queue");
      }
      const started = performance.now();
      const turn = await handler.send(sessionId, message);
      log.info("turn done", {
        sessionId,
        jobId: job.id ?? "",
        path: turn.path,
        milliseconds: Math.round(performance.now() - started),
      });
      return turn;
    },
    { connection: connectionFromUrl(queueUrl), concurrency },
  );
  worker.on("failed", (job, error) => {
    log.error("turn failed", { jobId: job?.id ?? "", error: error.message });
  });
  worker.on("error", (error) => {
    log.error("queue connection", { error: error.message });
  });
  return worker;
}
