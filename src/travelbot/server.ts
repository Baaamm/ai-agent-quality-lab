import { randomUUID } from "node:crypto";
import { getActiveTraceId } from "@langfuse/tracing";
import Fastify from "fastify";
import { z } from "zod";
import type { Tracer } from "../obs/tracer.js";
import type { Bot } from "./bot.js";
import { type LangfuseApi, SPAN, sendScore } from "./langfuse.js";
import { BotMetrics } from "./metrics.js";
import { PAGE } from "./page.js";

const ChatBody = z.strictObject({
  sessionId: z.uuid().optional(),
  message: z.string().trim().min(1).max(500),
});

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
      const run = () => bot.send(sessionId, body.data.message);
      const turn = tracer
        ? await tracer.withSession(sessionId, () =>
            tracer.run(
              SPAN,
              "chain",
              async (span) => {
                const result = await run();
                span.set({ output: result.reply, metadata: { path: result.path } });
                const traceId = getActiveTraceId();
                // Not awaited: a slow or missing Langfuse must not delay the customer.
                if (scores && traceId) {
                  sendScore(scores, traceId, result.path.includes("other") ? 1 : 0).catch(
                    (err: unknown) => console.warn(String(err)),
                  );
                }
                return result;
              },
              body.data.message,
            ),
          )
        : await run();
      metrics.turn(turn.path, (performance.now() - started) / 1000);
      return { sessionId, ...turn };
    } catch (err) {
      metrics.error();
      console.error(err);
      return reply.code(500).send({ error: "internal error" });
    }
  });

  return app;
}
