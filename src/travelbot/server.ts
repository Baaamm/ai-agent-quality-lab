import { randomUUID } from "node:crypto";
import { getActiveTraceId } from "@langfuse/tracing";
import Fastify from "fastify";
import { z } from "zod";
import type { Tracer } from "../obs/tracer.js";
import type { Bot, Turn } from "./bot.js";
import { type LangfuseApi, SPAN, sendScore } from "./langfuse.js";
import { BotMetrics } from "./metrics.js";
import { PAGE } from "./page.js";

const ChatBody = z.strictObject({
  sessionId: z.uuid().optional(),
  message: z.string().trim().min(1).max(500),
});

interface TurnDependencies {
  bot: Bot;
  tracer?: Tracer | undefined;
  scores?: LangfuseApi | undefined;
}

/** Marks in Langfuse whether the bot understood the message. */
function reportScore(scores: LangfuseApi | undefined, path: string[]): void {
  const traceId = getActiveTraceId();
  if (!scores || !traceId) {
    return;
  }
  // Not awaited: a slow or missing Langfuse must not delay the customer.
  sendScore(scores, traceId, path.includes("other") ? 1 : 0).catch((error: unknown) =>
    console.warn(String(error)),
  );
}

/** One turn of the bot. With tracing it is recorded in Langfuse under its session. */
function runTurn(
  { bot, tracer, scores }: TurnDependencies,
  sessionId: string,
  message: string,
): Promise<Turn> {
  if (!tracer) {
    return bot.send(sessionId, message);
  }
  return tracer.withSession(sessionId, () =>
    tracer.run(
      SPAN,
      "chain",
      async (span) => {
        const turn = await bot.send(sessionId, message);
        span.set({ output: turn.reply, metadata: { path: turn.path } });
        reportScore(scores, turn.path);
        return turn;
      },
      message,
    ),
  );
}

/** No login on purpose: bind to localhost or keep it behind the cluster network. */
export function buildServer(bot: Bot, tracer?: Tracer, scores?: LangfuseApi) {
  const app = Fastify({ bodyLimit: 4096 });
  const metrics = new BotMetrics();

  app.get("/", async (_req, reply) => reply.type("text/html; charset=utf-8").send(PAGE));

  app.get("/health", async () => ({ status: "ok" }));

  app.get("/metrics", async (_req, reply) =>
    reply.type("text/plain; version=0.0.4").send(metrics.render()),
  );

  app.post("/chat", async (req, reply) => {
    const body = ChatBody.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "invalid request" });
    }
    const sessionId = body.data.sessionId ?? randomUUID();
    const started = performance.now();
    try {
      const turn = await runTurn({ bot, tracer, scores }, sessionId, body.data.message);
      metrics.turn(turn.path, (performance.now() - started) / 1000);
      return { sessionId, ...turn };
    } catch (error) {
      metrics.error();
      console.error(error);
      return reply.code(500).send({ error: "internal error" });
    }
  });

  return app;
}
