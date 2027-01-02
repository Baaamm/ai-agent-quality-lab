import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { log } from "../obs/log.js";
import type { Tracer } from "../obs/tracer.js";
import type { LangfuseApi } from "./langfuse.js";
import { BotMetrics } from "./metrics.js";
import { PAGE } from "./page.js";
import { type TurnHandler, withTracing } from "./turn.js";

const ChatBody = z.strictObject({
  sessionId: z.uuid().optional(),
  message: z.string().trim().min(1).max(500),
});

function registerChat(app: FastifyInstance, handler: TurnHandler, metrics: BotMetrics): void {
  app.post("/chat", async (req, reply) => {
    const body = ChatBody.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "invalid request" });
    }
    const sessionId = body.data.sessionId ?? randomUUID();
    const started = performance.now();
    try {
      const turn = await handler.send(sessionId, body.data.message);
      const milliseconds = performance.now() - started;
      metrics.turn(turn.path, milliseconds / 1000);
      log.info("request done", {
        sessionId,
        path: turn.path,
        milliseconds: Math.round(milliseconds),
      });
      return { sessionId, ...turn };
    } catch (error) {
      metrics.error();
      log.error("request failed", { sessionId, error: String(error) });
      return reply.code(500).send({ error: "internal error" });
    }
  });
}

/** No login on purpose: bind to localhost or keep it behind the cluster network. */
export function buildServer(bot: TurnHandler, tracer?: Tracer, scores?: LangfuseApi) {
  const handler = withTracing(bot, tracer, scores);
  const app = Fastify({ bodyLimit: 4096 });
  const metrics = new BotMetrics();

  app.get("/", async (_req, reply) => reply.type("text/html; charset=utf-8").send(PAGE));

  app.get("/health", async () => ({ status: "ok" }));

  app.get("/metrics", async (_req, reply) =>
    reply.type("text/plain; version=0.0.4").send(metrics.render()),
  );

  registerChat(app, handler, metrics);
  return app;
}
