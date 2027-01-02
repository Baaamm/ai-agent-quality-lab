/** Entry point: reads the arguments, sets up the backends and hands over to one command. */
import { parseArgs } from "node:util";
import { benchmarkCommand } from "./commands/benchmark.js";
import { type CliValues, type CommandContext, DATA_DIR, REPORT_DIR } from "./commands/context.js";
import { evalMetricsCommand } from "./commands/eval-metrics.js";
import { optimizeCommand } from "./commands/optimize.js";
import { reviewApplyCommand, reviewQueueCommand } from "./commands/review.js";
import { ingestCommand, serveCommand } from "./commands/server.js";
import { simulateCommand } from "./commands/simulate.js";
import { type Env, loadEnv } from "./config/env.js";
import { createLiveBackends, createOfflineBackends } from "./eval/system.js";
import { GOLDEN_COMMANDS, runGoldenCommand } from "./golden-cli.js";
import { createLangfuseTracer } from "./obs/langfuse.js";
import { NoopTracer } from "./obs/tracer.js";
import { parseCount } from "./util/number.js";

const COMMANDS: Record<string, (context: CommandContext) => Promise<void>> = {
  ingest: ingestCommand,
  serve: serveCommand,
  simulate: simulateCommand,
  benchmark: benchmarkCommand,
  optimize: optimizeCommand,
  "review-queue": reviewQueueCommand,
  "review-apply": reviewApplyCommand,
  "eval-metrics": evalMetricsCommand,
};

const USAGE =
  "Usage: cli.ts <ingest|serve|simulate|benchmark|optimize|review-queue|review-apply|eval-metrics|golden-from-traces|golden-apply> [--offline]\n" +
  "  simulate: [--settings F] [--rounds N] [--disable-suite a,b] [--only-suite a,b]\n" +
  "            [--min-improvement X] [--format md,html,json]\n" +
  "  benchmark: [--strategies a,b+c] [--budget N] [--seeds N] [--noise 0,0.01] [--target X]\n" +
  "  optimize: [--strategy rules+search-adaptive] [--budget N] [--seed N] [--noise X]\n" +
  "  review-queue: write proposals to review; review-apply: apply the approved ones [--file F]\n" +
  "  golden-*: [--file F] [--limit N]";

function parseCommandLine() {
  return parseArgs({
    allowPositionals: true,
    options: {
      offline: { type: "boolean", default: false },
      rounds: { type: "string" },
      settings: { type: "string" },
      "disable-suite": { type: "string" },
      "only-suite": { type: "string" },
      "min-improvement": { type: "string" },
      format: { type: "string" },
      strategy: { type: "string" },
      strategies: { type: "string" },
      budget: { type: "string" },
      seeds: { type: "string" },
      seed: { type: "string" },
      noise: { type: "string" },
      target: { type: "string" },
      file: { type: "string" },
      "push-url": { type: "string" },
      limit: { type: "string", default: "100" },
    },
  });
}

/** The golden-set commands need no backends. */
async function runGolden(
  command: (typeof GOLDEN_COMMANDS)[number],
  values: CliValues,
  env: Env,
): Promise<void> {
  process.exitCode = await runGoldenCommand(command, {
    dataDir: DATA_DIR,
    reportDir: REPORT_DIR,
    env,
    file: values.file,
    limit: parseCount(values.limit ?? "100", "--limit"),
  });
}

async function main(): Promise<void> {
  const { positionals, values } = parseCommandLine();
  const name = positionals[0] ?? "";
  const env = loadEnv();

  const goldenCommand = GOLDEN_COMMANDS.find((candidate) => candidate === name);
  if (goldenCommand) {
    await runGolden(goldenCommand, values, env);
    return;
  }

  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  const langfuse = createLangfuseTracer(env);
  const tracer = langfuse?.tracer ?? new NoopTracer();
  const backends = values.offline ? createOfflineBackends() : createLiveBackends(env);
  try {
    await command({ values, env, backends, tracer });
  } finally {
    await tracer.flush();
    await langfuse?.shutdown();
    await backends.close?.();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
