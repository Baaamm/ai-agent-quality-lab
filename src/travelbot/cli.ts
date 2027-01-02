import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { loadEnv } from "../config/env.js";
import { createLangfuseTracer } from "../obs/langfuse.js";
import { log } from "../obs/log.js";
import { parseCount, parseShare } from "../util/number.js";
import { buildProvenance, contentHash, type Provenance } from "../util/provenance.js";
import { evaluateAdvice } from "./advice-eval.js";
import { Bot } from "./bot.js";
import { readConcurrency } from "./concurrency.js";
import { formatConfidenceReport, type LabeledQuestion, measureQuestion } from "./confidence.js";
import { DEFAULT_CONFIG_PATH, loadConfig } from "./config.js";
import {
  AdviceCasesSchema,
  type Case,
  CasesSchema,
  compare,
  evaluate,
  gateFailures,
  passedCount,
} from "./evaluate.js";
import { langfuseApi, readTurns } from "./langfuse.js";
import { formatGroqStats } from "./model-http.js";
import { optimize } from "./optimize.js";
import { systemPrompt } from "./prompt.js";
import { openQueuedTurns, startTurnWorker } from "./queue.js";
import { buildServer } from "./server.js";
import { postgresSessionLock } from "./session-lock.js";
import { analyse, sendTraffic, TrafficSchema, waitForTurns } from "./simulate.js";
import { formatReport, resultRecord, type SimulationOutcome } from "./simulation-report.js";
import { PostgresStore } from "./store.js";
import { type TurnHandler, withTracing } from "./turn.js";
import { createUnderstander, llmStats } from "./understand.js";
import { buildWorkerServer } from "./worker-server.js";

const CASES_PATH = "data/travelbot/cases.json";
const END_TEST_PATH = "data/travelbot/endtest.json";
const ADVICE_CASES_PATH = "data/travelbot/cases-advise.json";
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

/** Runs `shutdown` once on the first stop signal of Kubernetes or the terminal. */
function onStop(shutdown: () => Promise<void>): void {
  const stop = async () => {
    await shutdown();
    process.exit(0);
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

/** With QUEUE_URL the API only queues messages and "worker" processes answer them. */
async function createApiHandler(): Promise<{ handler: TurnHandler; close: () => Promise<void> }> {
  const queueUrl = process.env.QUEUE_URL;
  if (queueUrl) {
    const queued = await openQueuedTurns(queueUrl);
    return { handler: queued, close: () => queued.close() };
  }
  const { bot, close } = await createBot();
  return { handler: bot, close };
}

async function serve(): Promise<void> {
  const { handler, close } = await createApiHandler();
  // In queue mode the workers record the turns, because they run the bot.
  const langfuse = process.env.QUEUE_URL ? undefined : createLangfuseTracer(loadEnv());
  const app = buildServer(handler, langfuse?.tracer, langfuse ? langfuseApi() : undefined);
  onStop(async () => {
    await app.close();
    await langfuse?.shutdown();
    await close();
  });
  // No login, so only localhost unless a container sets the host explicitly.
  const host = process.env.TRAVELBOT_HOST ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? 8080);
  await app.listen({ host, port });
  log.info("travelbot api started", { url: `http://${host}:${port}` });
}

/** Answers queued messages. Sessions live in Postgres, so any worker can take any message. */
async function runWorker(): Promise<void> {
  const queueUrl = process.env.QUEUE_URL;
  const databaseUrl = process.env.DATABASE_URL;
  if (!queueUrl || !databaseUrl) {
    throw new Error("worker needs QUEUE_URL and DATABASE_URL");
  }
  const concurrency = readConcurrency(process.env.WORKER_CONCURRENCY);
  const { bot, close } = await createBot();
  const langfuse = createLangfuseTracer(loadEnv());
  const lock = postgresSessionLock(databaseUrl, concurrency);
  const handler = lock.protect(withTracing(bot, langfuse?.tracer, langfuseApi()));
  const worker = startTurnWorker(queueUrl, handler, { concurrency });
  const app = buildWorkerServer(() => worker.isRunning());
  onStop(async () => {
    await app.close();
    // Waits for the running turns before the connections close.
    await worker.close();
    await lock.close();
    await langfuse?.shutdown();
    await close();
  });
  const host = process.env.TRAVELBOT_HOST ?? "127.0.0.1";
  await app.listen({ host, port: Number(process.env.PORT ?? 8080) });
  log.info("travelbot worker started", { concurrency });
}

async function chat(): Promise<void> {
  const { bot, close } = await createBot();
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const session = `cli-${Date.now()}`;
  console.log('Demo with mock data. "exit" ends the chat.');
  terminal.setPrompt("> ");
  terminal.prompt();
  for await (const line of terminal) {
    if (line.trim() === "exit") {
      break;
    }
    if (line.trim()) {
      const turn = await bot.send(session, line.trim());
      console.log(`${turn.reply}\n  [${turn.path.join(" > ")}]`);
    }
    terminal.prompt();
  }
  terminal.close();
  await close();
}

/** "eval advise": needs Groq, because only that provider has the free "advise" step. */
async function runEvalAdvise(): Promise<void> {
  const config = loadConfig(DEFAULT_CONFIG_PATH, { ...process.env, TRAVELBOT_PROVIDER: "groq" });
  const cases = AdviceCasesSchema.parse(JSON.parse(readFileSync(ADVICE_CASES_PATH, "utf8")));
  const trials = parseCount(process.env.EVAL_TRIALS || "2", "EVAL_TRIALS");
  const stable = await evaluateAdvice(config, cases, trials);
  console.log(`${stable}/${cases.length} cases passed in all ${trials} trials`);
  console.log(`classifier answered ${llmStats.ok}, rules ${llmStats.fallback}`);
  console.log(`model ${config.model.name}`);
  console.log(formatGroqStats());
  // A booking makes its trial fail, so this covers unwanted bookings too.
  if (stable < cases.length) {
    process.exitCode = 1;
  }
}

/** Asks the local model every end test question and reports confidence, time and right or wrong. */
async function runEvalConfidence(): Promise<void> {
  const config = loadConfig(DEFAULT_CONFIG_PATH, process.env);
  const target = {
    baseUrl: config.model.baseUrl,
    model: config.model.name,
    system: systemPrompt(config.ollamaInstructions),
  };
  const questions = JSON.parse(readFileSync(END_TEST_PATH, "utf8")) as LabeledQuestion[];
  const results = [];
  // One after the other, so that the times are not distorted by each other.
  for (const question of questions) {
    results.push(await measureQuestion(target, question));
  }
  console.log(formatConfidenceReport(target.model, results));
}

/** "eval model" uses the provider from the environment, "eval" alone always the keyword rules. */
async function runEval(mode?: string): Promise<void> {
  if (mode === "advise") {
    return runEvalAdvise();
  }
  if (mode === "confidence") {
    return runEvalConfidence();
  }
  const config = loadConfig(DEFAULT_CONFIG_PATH, mode === "model" ? process.env : {});
  const understand = mode === "model" ? createUnderstander(config) : undefined;
  const cases = readCases();
  const results = await evaluate(
    config,
    cases,
    understand,
    readConcurrency(process.env.TRAVELBOT_CONCURRENCY),
  );
  for (const result of results) {
    console.log(`${result.passed ? "ok  " : "FAIL"} ${result.id} ${result.path.join(">")}`);
  }
  console.log(`${passedCount(results)}/${results.length} passed`);
  if (mode === "model") {
    console.log(`model answered ${llmStats.ok}, rules ${llmStats.fallback}`);
  }
  const failures = gateFailures(results, cases);
  if (failures.length > 0) {
    console.error(`failed the gate: ${failures.join(", ")}`);
    process.exitCode = 1;
  }
}

/** Writes a proposal. --apply changes the config file only if the gate accepts; a human merges. */
async function runOptimize(apply: boolean): Promise<void> {
  const proposal = await optimize(loadConfig(DEFAULT_CONFIG_PATH, {}), readCases());
  const { config, ...summary } = proposal;
  mkdirSync("reports", { recursive: true });
  writeFileSync("reports/travelbot-proposal.json", `${JSON.stringify(proposal, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
  if (apply && proposal.accepted) {
    writeFileSync(DEFAULT_CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
    console.log(`written: ${DEFAULT_CONFIG_PATH}`);
  }
}

const readTraffic = () =>
  TrafficSchema.parse(
    JSON.parse(readFileSync(process.env.SIM_TRAFFIC || "data/travelbot/traffic.json", "utf8")),
  );

/** Traffic against a running bot, turns read back from Langfuse, optimizer if the alarm rule fires. */
async function runSimulate(): Promise<void> {
  const api = langfuseApi();
  if (!api) {
    throw new Error("LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are required");
  }
  const botUrl = process.env.TRAVELBOT_URL ?? "http://127.0.0.1:8080";
  const rounds = parseCount(process.env.SIM_ROUNDS || "5", "SIM_ROUNDS");
  const threshold = parseShare(process.env.SIM_THRESHOLD || "0.2", "SIM_THRESHOLD");
  const traffic = readTraffic();
  const config = loadConfig(DEFAULT_CONFIG_PATH, {});
  const cases = readCases();

  const from = new Date(Date.now() - 5_000);
  const concurrency = readConcurrency(process.env.TRAVELBOT_CONCURRENCY);
  const sent = await sendTraffic(botUrl, traffic, rounds, fetch, concurrency);
  const turns = await waitForTurns(() => readTurns(api, from), sent);
  const analysis = await analyse(config, cases, traffic, turns, threshold);
  const provenance = buildProvenance({
    seed: null,
    promptHash: contentHash(config),
    datasetHash: contentHash({ cases, traffic }),
    // The same source as "classifier" in the history: this process does not see the bot.
    models: [{ role: "classifier", name: process.env.LLM_PROVIDER || "rules", digest: null }],
  });
  saveSimulation({ sent, read: turns.length, threshold, analysis }, cases, provenance);
}

/** Writes the report. An accepted proposal is applied to the files, so the workflow can open a PR. */
function saveSimulation(outcome: SimulationOutcome, cases: Case[], provenance: Provenance): void {
  const report = formatReport(outcome);
  console.log(report);
  mkdirSync("reports", { recursive: true });
  writeFileSync("reports/travelbot-simulation.md", `${report}\n`);
  writeFileSync(
    "reports/travelbot-result.json",
    `${JSON.stringify(resultRecord(outcome, process.env, provenance), null, 2)}\n`,
  );
  const { proposal, newCases } = outcome.analysis;
  if (proposal?.accepted) {
    writeFileSync(DEFAULT_CONFIG_PATH, `${JSON.stringify(proposal.config, null, 2)}\n`);
    writeFileSync(CASES_PATH, `${JSON.stringify([...cases, ...newCases], null, 2)}\n`);
  }
}

/** Fails if a case got worse than with the config of another branch, or a case was dropped. */
async function runCompare(baseConfig?: string, baseCases?: string): Promise<void> {
  if (!baseConfig || !baseCases) {
    throw new Error("usage: travelbot compare <config> <cases>");
  }
  const result = await compare(
    loadConfig(baseConfig, {}),
    loadConfig(DEFAULT_CONFIG_PATH, {}),
    readCases(),
    CasesSchema.parse(JSON.parse(readFileSync(baseCases, "utf8"))),
  );
  console.log(JSON.stringify(result, null, 2));
  if (result.regressions.length > 0 || result.removed.length > 0) {
    process.exitCode = 1;
  }
}

type Command = (args: string[]) => Promise<void>;

const COMMANDS = new Map<string, Command>([
  ["serve", serve],
  ["worker", runWorker],
  ["chat", chat],
  ["eval", ([mode]) => runEval(mode)],
  ["simulate", runSimulate],
  ["compare", ([baseConfig, baseCases]) => runCompare(baseConfig, baseCases)],
  ["optimize", (args) => runOptimize(args.includes("--apply"))],
]);

const [name = "serve", ...args] = process.argv.slice(2);
const command = COMMANDS.get(name);
if (command) {
  await command(args);
} else {
  console.error(
    "usage: travelbot serve | worker | chat | eval | optimize [--apply] | simulate | compare <config> <cases>",
  );
  process.exitCode = 2;
}
