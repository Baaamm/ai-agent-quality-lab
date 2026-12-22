import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { loadEnv } from "../config/env.js";
import { createLangfuseTracer } from "../obs/langfuse.js";
import { Bot } from "./bot.js";
import { DEFAULT_CONFIG_PATH, loadConfig } from "./config.js";
import { CasesSchema, evaluate, passedCount } from "./evaluate.js";
import { optimize } from "./optimize.js";
import { buildServer } from "./server.js";
import { PostgresStore } from "./store.js";

const CASES_PATH = "data/reisebot/cases.json";
const readCases = () => CasesSchema.parse(JSON.parse(readFileSync(CASES_PATH, "utf8")));

async function createBot(): Promise<{ bot: Bot; close: () => Promise<void> }> {
  const config = loadConfig();
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.warn("DATABASE_URL not set: state is kept in memory and lost on restart.");
    return { bot: new Bot(config), close: async () => {} };
  }
  const store = await PostgresStore.open(url);
  const saver = PostgresSaver.fromConnString(url);
  await saver.setup();
  return {
    bot: new Bot(config, store, saver),
    close: async () => {
      await store.close();
      await saver.end();
    },
  };
}

async function serve(): Promise<void> {
  const { bot, close } = await createBot();
  const langfuse = createLangfuseTracer(loadEnv());
  const app = buildServer(bot, langfuse?.tracer);
  const stop = async () => {
    await app.close();
    await langfuse?.shutdown();
    await close();
    process.exit(0);
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  // No login, so only localhost unless a container sets the host explicitly.
  const host = process.env.REISEBOT_HOST ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? 8080);
  await app.listen({ host, port });
  console.log(`reisebot on http://${host}:${port}`);
}

async function chat(): Promise<void> {
  const { bot, close } = await createBot();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const session = `cli-${Date.now()}`;
  console.log('Demo with mock data. "exit" ends the chat.');
  rl.setPrompt("> ");
  rl.prompt();
  for await (const line of rl) {
    if (line.trim() === "exit") break;
    if (line.trim()) {
      const turn = await bot.send(session, line.trim());
      console.log(`${turn.reply}\n  [${turn.path.join(" > ")}]`);
    }
    rl.prompt();
  }
  rl.close();
  await close();
}

async function runEval(): Promise<void> {
  const results = await evaluate(loadConfig(DEFAULT_CONFIG_PATH, {}), readCases());
  for (const r of results) console.log(`${r.passed ? "ok  " : "FAIL"} ${r.id} ${r.path.join(">")}`);
  console.log(`${passedCount(results)}/${results.length} passed`);
  if (results.some((r) => !r.bookingsOk)) process.exitCode = 1;
}

/** Writes a proposal. --apply changes the config file only if the gate accepts; a human merges. */
async function runOptimize(apply: boolean): Promise<void> {
  const proposal = await optimize(loadConfig(DEFAULT_CONFIG_PATH, {}), readCases());
  const { config, ...summary } = proposal;
  mkdirSync("reports", { recursive: true });
  writeFileSync("reports/reisebot-proposal.json", `${JSON.stringify(proposal, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
  if (apply && proposal.accepted) {
    writeFileSync(DEFAULT_CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
    console.log(`written: ${DEFAULT_CONFIG_PATH}`);
  }
}

const [command = "serve", ...args] = process.argv.slice(2);
if (command === "serve") await serve();
else if (command === "chat") await chat();
else if (command === "eval") await runEval();
else if (command === "optimize") await runOptimize(args.includes("--apply"));
else {
  console.error("usage: reisebot serve | chat | eval | optimize [--apply]");
  process.exitCode = 2;
}
