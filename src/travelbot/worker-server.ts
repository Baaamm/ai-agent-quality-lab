import Fastify from "fastify";
import { BotMetrics } from "./metrics.js";

/** A worker takes no requests. This only answers the health checks and Prometheus. */
export function buildWorkerServer(isRunning: () => boolean) {
  const app = Fastify();
  const metrics = new BotMetrics();

  app.get("/health", async (_req, reply) => {
    if (!isRunning()) {
      return reply.code(503).send({ status: "stopped" });
    }
    return { status: "ok" };
  });

  app.get("/metrics", async (_req, reply) =>
    reply.type("text/plain; version=0.0.4").send(metrics.render()),
  );

  return app;
}
