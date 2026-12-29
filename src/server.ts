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

/** Constant-time comparison, so response times do not reveal the token. */
function safeEqual(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

/** Everything the routes need. */
interface ServerContext {
  options: ServerOptions;
  agent: Agent;
  killSwitch: KillSwitch;
  chunks: () => number;
}

/** Tools run in-process unless an MCP server command is configured. */
async function connectTools(mcpCommand: string | undefined): Promise<ToolExecutor> {
  const [command, ...args] = mcpCommand?.split(/\s+/) ?? [];
  return command ? McpToolExecutor.connect(command, args) : new InProcessToolExecutor();
}

function registerMetrics(app: FastifyInstance, { killSwitch, chunks }: ServerContext): void {
  const metrics = new Metrics();
  metrics.gauge("ai_agent_quality_lab_kill_switch_engaged", () => (killSwitch.isEngaged() ? 1 : 0));
  metrics.gauge("ai_agent_quality_lab_indexed_chunks", chunks);
  app.addHook("onResponse", async (req, reply) => {
    // routeOptions.url is the pattern, so unknown paths cannot create new label values.
    const route = req.routeOptions?.url ?? "unmatched";
    metrics.observeRequest(route, req.method, reply.statusCode, reply.elapsedTime / 1000);
  });
  // Cluster-internal scrape target. Do not expose it publicly; the NetworkPolicy limits who may read it.
  app.get("/metrics", async (_req, reply) =>
    reply.type("text/plain; version=0.0.4").send(metrics.render()),
  );
}

function registerAsk(app: FastifyInstance, { options, agent }: ServerContext): void {
  const sessions = new SessionStore(() => new Session(agent, options.config.conversation));
  app.post("/ask", async (req, reply) => {
    const body = askBody.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: z.prettifyError(body.error) });
    }
    const { question, sessionId } = body.data;
    const ask = { confirmed: body.data.confirmed ?? false };
    const result = sessionId
      ? await sessions.get(sessionId).ask(question, ask)
      : await agent.run(question, ask);
    const code = result.status === "blocked_killswitch" ? 503 : 200;
    return reply.code(code).send({
      status: result.status,
      answer: result.answer,
      sources: result.contexts.map((context) => context.chunk.id),
      steps: result.steps,
    });
  });
}

function registerKillSwitch(app: FastifyInstance, { options, killSwitch }: ServerContext): void {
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
  const tools = await connectTools(options.mcpCommand);
  const agent = new Agent({
    llm: options.backends.makeLlm(),
    pipeline: system.pipeline,
    tools,
    config: options.config,
    killSwitch,
    tracer: options.tracer,
  });
  const context: ServerContext = {
    options,
    agent,
    killSwitch,
    chunks: () => system.ingest.chunks,
  };

  registerMetrics(app, context);
  app.get("/health", async () => ({
    status: "ok",
    chunks: context.chunks(),
    killSwitch: killSwitch.isEngaged(),
  }));
  registerAsk(app, context);
  registerKillSwitch(app, context);

  app.addHook("onClose", async () => {
    if (tools instanceof McpToolExecutor) {
      await tools.close();
    }
    await options.backends.close?.();
  });
  return app;
}
