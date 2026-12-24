import { prepareSystem } from "../eval/system.js";
import { buildServer } from "../server.js";
import { type CommandContext, loadActiveConfig, loadCorpus } from "./context.js";

/** Builds the index once and reports what went in. */
export async function ingestCommand({ backends, tracer }: CommandContext): Promise<void> {
  const config = await loadActiveConfig();
  const { ingest } = await prepareSystem(backends, await loadCorpus(), config, tracer);
  console.log(
    `Indexed ${ingest.docs} documents as ${ingest.chunks} chunks (${ingest.quarantined} quarantined).`,
  );
}

export async function serveCommand({ env, backends, tracer }: CommandContext): Promise<void> {
  const app = await buildServer({
    backends,
    corpus: await loadCorpus(),
    config: await loadActiveConfig(),
    tracer,
    adminToken: process.env.ADMIN_TOKEN,
    mcpCommand: process.env.MCP_SERVER_COMMAND,
    logLevel: env.LOG_LEVEL,
  });
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void app.close());
  }
}
