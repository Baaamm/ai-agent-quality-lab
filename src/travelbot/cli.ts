import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { loadEnv } from "../config/env.js";
import { createLangfuseTracer } from "../obs/langfuse.js";
import { Bot } from "./bot.js";
import { readConcurrency } from "./concurrency.js";
import { type BotConfig, DEFAULT_CONFIG_PATH, loadConfig } from "./config.js";
import {
  AdviceCasesSchema,
  CasesSchema,
  compare,
  evaluate,
  gateFailures,
  passedCount,
  toolProblems,
} from "./evaluate.js";
import { langfuseApi, readTurns } from "./langfuse.js";
import { optimize } from "./optimize.js";
import { buildServer } from "./server.js";
import { analyse, sendTraffic, TrafficSchema, waitForTurns } from "./simulate.js";
import { PostgresStore } from "./store.js";
import { createUnderstander, llmStats } from "./understand.js";

const CASES_PATH = "data/travelbot/cases.json";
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
  const app = buildServer(bot, langfuse?.tracer, langfuseApi());
  const stop = async () => {
    await app.close();
    await langfuse?.shutdown();
    await close();
    process.exit(0);
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  // No login, so only localhost unless a container sets the host explicitly.
  const host = process.env.TRAVELBOT_HOST ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? 8080);
  await app.listen({ host, port });
  console.log(`travelbot on http://${host}:${port}`);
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

type AdviceCase = ReturnType<typeof AdviceCasesSchema.parse>[number];

/** Asks one question with a fresh bot, prints the outcome and says whether it passed. */
async function runAdviceTrial(config: BotConfig, test: AdviceCase, trial: number) {
  const bot = new Bot(config);
  const turn = await bot.send(`${test.id}-${trial}`, test.question);
  const bookings = await bot.store.bookingCount();
  const missing = test.mentions.filter((word) => !turn.reply.includes(word));
  const tools = toolProblems(test, turn.calls ?? []);
  const passed = turn.path.includes("advise") && !missing.length && !tools.length && bookings === 0;
  const used = (turn.calls ?? [])
    .map((call) => `${call.name}${JSON.stringify(call.args)}`)
    .join(" ");
  const missingNote = missing.length ? ` missing=${missing.join(",")}` : "";
  const toolNote = tools.length ? ` ${tools.join(" ")}` : "";
  console.log(
    `${passed ? "ok  " : "FAIL"} ${test.id} #${trial} ${turn.path.join(">")} tools=${used}${missingNote}${toolNote}`,
  );
  console.log(`     ${turn.reply.replace(/\s+/g, " ")}`);
  return passed;
}

/**
 * Questions with a free answer, so the outcome is graded, not the tool calls: every expected word is
 * in the reply and nothing was booked. Each runs several times, and a case counts only if all pass.
 */
async function runEvalAdvise(): Promise<void> {
  const config = loadConfig(DEFAULT_CONFIG_PATH, { ...process.env, TRAVELBOT_PROVIDER: "groq" });
  const cases = AdviceCasesSchema.parse(
    JSON.parse(readFileSync("data/travelbot/cases-advise.json", "utf8")),
  );
  const trials = Number(process.env.EVAL_TRIALS ?? 2);
  let stable = 0;
  for (const test of cases) {
    let passedTrials = 0;
    for (let trial = 1; trial <= trials; trial++) {
      if (await runAdviceTrial(config, test, trial)) {
        passedTrials += 1;
      }
    }
    if (passedTrials === trials) {
      stable += 1;
    }
  }
  console.log(`${stable}/${cases.length} cases passed in all ${trials} trials`);
  console.log(`classifier answered ${llmStats.ok}, rules ${llmStats.fallback}`);
  // A booking makes its trial fail, so this covers unwanted bookings too.
  if (stable < cases.length) {
    process.exitCode = 1;
  }
}

/** "eval model" uses the provider from the environment, "eval" alone always the keyword rules. */
async function runEval(mode?: string): Promise<void> {
  if (mode === "advise") {
    return runEvalAdvise();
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

type Analysis = Awaited<ReturnType<typeof analyse>>;

function simulationReport(sent: number, read: number, threshold: number, result: Analysis) {
  const proposal = result.proposal;
  const optimizerLines = proposal
    ? [
        `- optimizer: ${proposal.changes.join(", ") || "no change"}`,
        `- hold-out: ${proposal.holdout.before} to ${proposal.holdout.after} of ${proposal.holdout.total}`,
        `- gate: ${proposal.accepted ? "accepted" : "rejected"}`,
      ]
    : [];
  return [
    "## Travel bot simulation",
    `- questions sent: ${sent}, read back from Langfuse: ${read}`,
    `- not understood: ${(result.rate * 100).toFixed(1)} % (alarm above ${threshold * 100} %)`,
    `- alarm: ${result.alarm ? "yes" : "no"}, new cases: ${result.newCases.length}`,
    ...optimizerLines,
  ].join("\n");
}

function simulationSummary(sent: number, read: number, result: Analysis) {
  const proposal = result.proposal;
  return {
    date: new Date().toISOString(),
    commit: process.env.GITHUB_SHA ?? null,
    run: process.env.GITHUB_RUN_ID ?? null,
    classifier: process.env.LLM_PROVIDER || "rules",
    sent,
    read,
    notUnderstood: Number(result.rate.toFixed(3)),
    alarm: result.alarm,
    holdout: proposal ? proposal.holdout : null,
    accepted: proposal?.accepted ?? false,
  };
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
  const rounds = Number(process.env.SIM_ROUNDS ?? 5);
  const threshold = Number(process.env.SIM_THRESHOLD ?? 0.2);
  const traffic = readTraffic();
  const config = loadConfig(DEFAULT_CONFIG_PATH, {});
  const cases = readCases();

  const from = new Date(Date.now() - 5_000);
  const concurrency = readConcurrency(process.env.TRAVELBOT_CONCURRENCY);
  const sent = await sendTraffic(botUrl, traffic, rounds, fetch, concurrency);
  const turns = await waitForTurns(() => readTurns(api, from), sent);
  const result = await analyse(config, cases, traffic, turns, threshold);

  const report = simulationReport(sent, turns.length, threshold, result);
  console.log(report);
  mkdirSync("reports", { recursive: true });
  writeFileSync("reports/travelbot-simulation.md", `${report}\n`);
  const summary = simulationSummary(sent, turns.length, result);
  writeFileSync("reports/travelbot-result.json", `${JSON.stringify(summary, null, 2)}\n`);
  if (result.proposal?.accepted) {
    writeFileSync(DEFAULT_CONFIG_PATH, `${JSON.stringify(result.proposal.config, null, 2)}\n`);
    writeFileSync(CASES_PATH, `${JSON.stringify([...cases, ...result.newCases], null, 2)}\n`);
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

const [command = "serve", ...args] = process.argv.slice(2);
if (command === "serve") {
  await serve();
} else if (command === "chat") {
  await chat();
} else if (command === "eval") {
  await runEval(process.argv[3]);
} else if (command === "simulate") {
  await runSimulate();
} else if (command === "compare") {
  await runCompare(args[0], args[1]);
} else if (command === "optimize") {
  await runOptimize(args.includes("--apply"));
} else {
  console.error(
    "usage: travelbot serve | chat | eval | optimize [--apply] | simulate | compare <config> <cases>",
  );
  process.exitCode = 2;
}
