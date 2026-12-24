import { timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { Agent } from "./agent/agent.js";
import { Session } from "./agent/conversation.js";
import { KillSwitch } from "./agent/killswitch.js";
import { SessionStore } from "./agent/session-store.js";
import type { SystemConfig } from "./config/system-config.js";
import type { Backends, Corpus } from "./eval/system.js";
import { prepareSystem } from "./eval/system.js";
import { McpToolExecutor } from "./mcp/client.js";
import { InProcessToolExecutor } from "./mcp/executor.js";
import type { ToolExecutor } from "./mcp/types.js";
import { Metrics } from "./obs/metrics.js";
import type { Tracer } from "./obs/tracer.js";

const askBody = z.object({
  question: z.string().min(1).max(2000),
  confirmed: z.boolean().optional(),
  /** Continue a conversation. Use an unguessable id, for example a random UUID. */
  sessionId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{8,64}$/)
    .optional(),
});
const killBody = z.object({
  action: z.enum(["engage", "reset"]),
  reason: z.string().max(200).optional(),
});

export interface ServerOptions {
  backends: Backends;
  corpus: Corpus;
  config: SystemConfig;
  tracer: Tracer;
  adminToken: string | undefined;
  /** e.g. "node dist/mcp/server.js". If unset, tools run in-process. */
  mcpCommand: string | undefined;
  logLevel: string;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: options.logLevel }, bodyLimit: 16 * 1024 });
  const system = await prepareSystem(
    options.backends,
    options.corpus,
    options.config,
    options.tracer,
  );
  const killSwitch = new KillSwitch(options.config.killSwitch);

  let tools: ToolExecutor = new InProcessToolExecutor();
  if (options.mcpCommand) {
    const [command, ...args] = options.mcpCommand.split(/\s+/);
    if (command) {
      tools = await McpToolExecutor.connect(command, args);
    }
  }
  const agent = new Agent({
    llm: options.backends.makeLlm(),
    pipeline: system.pipeline,
    tools,
    config: options.config,
    killSwitch,
    tracer: options.tracer,
  });

  const metrics = new Metrics();
  metrics.gauge("llm_eval_lab_kill_switch_engaged", () => (killSwitch.isEngaged() ? 1 : 0));
  metrics.gauge("llm_eval_lab_indexed_chunks", () => system.ingest.chunks);
  app.addHook("onResponse", async (req, reply) => {
    // routeOptions.url is the pattern, so unknown paths cannot create new label values.
    const route = req.routeOptions?.url ?? "unmatched";
    metrics.observeRequest(route, req.method, reply.statusCode, reply.elapsedTime / 1000);
  });

  const sessions = new SessionStore(() => new Session(agent, options.config.conversation));

  app.get("/health", async () => ({
    status: "ok",
    chunks: system.ingest.chunks,
    killSwitch: killSwitch.isEngaged(),
  }));

  // Cluster-internal scrape target. Do not expose it publicly; the NetworkPolicy limits who may read it.
  app.get("/metrics", async (_req, reply) =>
    reply.type("text/plain; version=0.0.4").send(metrics.render()),
  );

  app.post("/ask", async (req, reply) => {
    const body = askBody.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: z.prettifyError(body.error) });
    }
    const ask = { confirmed: body.data.confirmed ?? false };
    const result = body.data.sessionId
      ? await sessions.get(body.data.sessionId).ask(body.data.question, ask)
      : await agent.run(body.data.question, ask);
    const code = result.status === "blocked_killswitch" ? 503 : 200;
    return reply.code(code).send({
      status: result.status,
      answer: result.answer,
      sources: result.contexts.map((c) => c.chunk.id),
      steps: result.steps,
    });
  });

  app.post("/admin/killswitch", async (req, reply) => {
    if (!options.adminToken) {
      return reply.code(404).send({ error: "admin endpoint disabled" });
    }
    const header = req.headers.authorization ?? "";
    if (!safeEqual(header, `Bearer ${options.adminToken}`)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const body = killBody.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: z.prettifyError(body.error) });
    }
    if (body.data.action === "reset") {
      killSwitch.reset();
    } else if (!killSwitch.engage(body.data.reason ?? "manual")) {
      return reply.code(409).send({ error: "kill switch is disabled in the config" });
    }
    return { engaged: killSwitch.isEngaged() };
  });

  app.addHook("onClose", async () => {
    if (tools instanceof McpToolExecutor) {
      await tools.close();
    }
    await options.backends.close?.();
  });
  return app;
}
