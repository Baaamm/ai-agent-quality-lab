import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadEnv } from "./config/env.js";
import {
  DEFAULT_SETTINGS,
  type LabSettings,
  loadSettings,
  withOverrides,
} from "./config/lab-settings.js";
import {
  applyPatch,
  BASELINE_CONFIG,
  type SystemConfig,
  systemConfigSchema,
} from "./config/system-config.js";
import { loadTestData } from "./eval/golden.js";
import { pendingCandidates } from "./eval/review.js";
import {
  type Backends,
  createLiveBackends,
  createOfflineBackends,
  prepareSystem,
} from "./eval/system.js";
import { GOLDEN_COMMANDS, runGoldenCommand } from "./golden-cli.js";
import { pushMetrics, renderEvalMetrics } from "./obs/eval-metrics.js";
import { createLangfuseTracer, postScore } from "./obs/langfuse.js";
import { NoopTracer, type Tracer } from "./obs/tracer.js";
import { loadDocs, loadEdges } from "./rag/docs.js";
import { buildServer } from "./server.js";
import { runBenchmark } from "./sim/benchmark.js";
import { renderBenchmarkHtml, renderBenchmarkReport } from "./sim/benchmark-report.js";
import { evaluate } from "./sim/evaluate.js";
import { renderReport, renderRoundReport, roundFileName } from "./sim/report.js";
import { renderHtmlReport } from "./sim/report-html.js";
import { applyApproved, buildQueue, type Queue } from "./sim/review-queue.js";
import { simulate } from "./sim/runner.js";
import { createEnv, perturb } from "./sim/strategies/env.js";
import { parseSpec, runSpec } from "./sim/strategies/index.js";

const DATA_DIR = resolve(process.env.DATA_DIR ?? "data");
const REPORT_DIR = resolve(process.env.REPORT_DIR ?? "reports");
const ACTIVE_CONFIG = `${REPORT_DIR}/final-config.json`;

async function loadCorpus() {
  return {
    docs: await loadDocs(`${DATA_DIR}/docs`),
    edges: await loadEdges(`${DATA_DIR}/graph/edges.json`),
  };
}

async function loadActiveConfig(): Promise<SystemConfig> {
  const file = process.env.CONFIG_FILE ?? ACTIVE_CONFIG;
  try {
    return systemConfigSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch {
    console.warn(
      `No config at ${file}; using the baseline config. Run 'simulate' to produce an improved one.`,
    );
    return BASELINE_CONFIG;
  }
}

const list = (v: string | undefined): string[] =>
  v
    ? v
        .split(",")
        .map((x) => x.trim())
        .filter((x) => x !== "")
    : [];

/** Settings file (--settings, LAB_SETTINGS or ./lab.settings.json) plus command-line shortcuts. */
async function resolveSettings(values: {
  settings?: string | undefined;
  "disable-suite"?: string | undefined;
  "only-suite"?: string | undefined;
  rounds?: string | undefined;
  "min-improvement"?: string | undefined;
  format?: string | undefined;
}): Promise<LabSettings> {
  const explicit = values.settings ?? process.env.LAB_SETTINGS;
  const file = explicit ?? resolve("lab.settings.json");
  let base: LabSettings = DEFAULT_SETTINGS;
  try {
    base = await loadSettings(file);
  } catch (err) {
    // A missing default file means "defaults". A file that was asked for must exist and be valid.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" || explicit) throw err;
  }
  const num = (v: string | undefined, name: string): number | undefined => {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`--${name} must be a number`);
    return n;
  };
  return withOverrides(base, {
    disable: list(values["disable-suite"]),
    only: list(values["only-suite"]),
    formats: list(values.format),
    ...(values.rounds !== undefined ? { rounds: num(values.rounds, "rounds") as number } : {}),
    ...(values["min-improvement"] !== undefined
      ? { minImprovement: num(values["min-improvement"], "min-improvement") as number }
      : {}),
  });
}

function requireNumber(v: string, name: string): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} must be a number, got '${v}'`);
  return n;
}

async function evaluateConfig(
  backends: Backends,
  settings: LabSettings,
  env: ReturnType<typeof loadEnv>,
  config: SystemConfig,
) {
  const data = await loadTestData(`${DATA_DIR}/golden`);
  return evaluate(
    {
      backends,
      corpus: await loadCorpus(),
      data,
      deepEvalUrl: env.DEEPEVAL_URL,
      settings,
      perf: {
        budget: settings.performance.budget,
        pricePer1kTokens: settings.performance.pricePer1kTokens ?? env.COST_PER_1K_TOKENS,
      },
    },
    config,
    data.golden,
  );
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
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
  const command = positionals[0];
  const env = loadEnv();

  const goldenCommand = GOLDEN_COMMANDS.find((c) => c === command);
  if (goldenCommand) {
    process.exitCode = await runGoldenCommand(goldenCommand, {
      dataDir: DATA_DIR,
      reportDir: REPORT_DIR,
      env,
      file: values.file,
      limit: Number(values.limit),
    });
    return;
  }

  const langfuse = createLangfuseTracer(env);
  const tracer: Tracer = langfuse?.tracer ?? new NoopTracer();
  const backends: Backends = values.offline ? createOfflineBackends() : createLiveBackends(env);

  try {
    switch (command) {
      case "ingest": {
        const config = await loadActiveConfig();
        const system = await prepareSystem(backends, await loadCorpus(), config, tracer);
        console.log(
          `Indexed ${system.ingest.docs} documents as ${system.ingest.chunks} chunks (${system.ingest.quarantined} quarantined).`,
        );
        break;
      }
      case "serve": {
        const config = await loadActiveConfig();
        const app = await buildServer({
          backends,
          corpus: await loadCorpus(),
          config,
          tracer,
          adminToken: process.env.ADMIN_TOKEN,
          mcpCommand: process.env.MCP_SERVER_COMMAND,
          logLevel: env.LOG_LEVEL,
        });
        await app.listen({ port: env.PORT, host: "0.0.0.0" });
        for (const signal of ["SIGINT", "SIGTERM"] as const)
          process.once(signal, () => void app.close());
        return;
      }
      case "simulate": {
        const settings = await resolveSettings(values);
        const startedAt = new Date().toISOString();
        const runId = `sim-${startedAt.replace(/[^0-9]/g, "").slice(0, 14)}`;
        const roundDir = `${REPORT_DIR}/rounds/${backends.mode}-${runId}`;
        const roundMeta = {
          mode: backends.mode,
          model: backends.mode === "offline" ? "mock-llm" : env.LLM_MODEL,
          judge: backends.judge.name,
          startedAt,
          settings,
        };
        const result = await simulate(
          {
            backends,
            corpus: await loadCorpus(),
            data: await loadTestData(`${DATA_DIR}/golden`),
            tracer,
            deepEvalUrl: env.DEEPEVAL_URL,
            settings,
            perf: {
              budget: settings.performance.budget,
              pricePer1kTokens: settings.performance.pricePer1kTokens ?? env.COST_PER_1K_TOKENS,
            },
          },
          applyPatch(BASELINE_CONFIG, settings.baseline),
          {
            hooks: {
              around: (label, fn) => tracer.withSession(`${runId}-${label}`, fn),
              onRound: async (info) => {
                if (!settings.report.perRound) return;
                await mkdir(roundDir, { recursive: true });
                const file = `${roundDir}/${roundFileName(info.record.round)}`;
                await writeFile(file, renderRoundReport(info, roundMeta));
                console.log(`  -> ${file}`);
              },
              onEvaluation: async (label, e) => {
                console.log(
                  `${label.padEnd(34)} overall=${(e.summary.overall * 100).toFixed(1)}%  security=${(e.summary.security * 100).toFixed(0)}%  agent=${(e.summary.agent * 100).toFixed(0)}%`,
                );
                await postScore(env, {
                  sessionId: `${runId}-${label}`,
                  name: "overall",
                  value: e.summary.overall,
                });
                await postScore(env, {
                  sessionId: `${runId}-${label}`,
                  name: "security",
                  value: e.summary.security,
                });
              },
            },
          },
        );
        const meta = roundMeta;
        await mkdir(REPORT_DIR, { recursive: true });
        const base = `${REPORT_DIR}/simulation-${backends.mode}-${runId}`;
        const written: string[] = [];
        const emit = async (ext: "md" | "html" | "json", content: string) => {
          if (!settings.report.formats.includes(ext)) return;
          await writeFile(`${base}.${ext}`, content);
          await writeFile(`${REPORT_DIR}/latest.${ext}`, content);
          written.push(`${base}.${ext}`);
        };
        await emit("md", renderReport(result, meta));
        await emit("html", renderHtmlReport(result, meta));
        await emit("json", JSON.stringify(result, null, 2));
        const candidates = pendingCandidates(result.final.golden);
        await writeFile(
          `${REPORT_DIR}/golden-candidates.json`,
          `${JSON.stringify(candidates, null, 2)}\n`,
        );
        await writeFile(ACTIVE_CONFIG, `${JSON.stringify(result.final.config, null, 2)}\n`);
        console.log(
          `\nReports: ${written.join(", ") || "none"}\n` +
            (settings.report.perRound ? `Round reports: ${roundDir}/\n` : "") +
            `Improved config: ${ACTIVE_CONFIG}\n` +
            `Golden cases waiting for review: ${candidates.length} (${REPORT_DIR}/golden-candidates.json)`,
        );
        break;
      }
      case "benchmark": {
        const settings = await resolveSettings(values);
        const b = settings.benchmark;
        const numbers = (v: string | undefined, name: string): number[] | undefined =>
          v === undefined ? undefined : list(v).map((x) => requireNumber(x, name));
        const strategies = list(values.strategies);
        const options = {
          strategies: strategies.length > 0 ? strategies : b.strategies,
          seeds: values.seeds !== undefined ? requireNumber(values.seeds, "seeds") : b.seeds,
          budget: values.budget !== undefined ? requireNumber(values.budget, "budget") : b.budget,
          noise: numbers(values.noise, "noise") ?? b.noise,
          target: values.target !== undefined ? requireNumber(values.target, "target") : b.target,
        };
        for (const spec of options.strategies) parseSpec(spec);
        const runs = options.strategies.length * options.seeds * options.noise.length;
        console.log(
          `Benchmark: ${options.strategies.length} strategies x ${options.seeds} seeds x ${options.noise.length} noise levels = ${runs} runs, up to ${options.budget} evaluations each` +
            (backends.mode === "offline"
              ? ""
              : `\nLive mode: up to ${runs * options.budget} full evaluations against real models. This can take a long time and cost money.`),
        );
        const startedAt = new Date().toISOString();
        const runId = `bench-${startedAt.replace(/[^0-9]/g, "").slice(0, 14)}`;
        const result = await runBenchmark(
          {
            backends,
            corpus: await loadCorpus(),
            data: await loadTestData(`${DATA_DIR}/golden`),
            deepEvalUrl: env.DEEPEVAL_URL,
            settings,
            perf: {
              budget: settings.performance.budget,
              pricePer1kTokens: settings.performance.pricePer1kTokens ?? env.COST_PER_1K_TOKENS,
            },
          },
          { ...options, baseline: applyPatch(BASELINE_CONFIG, settings.baseline) },
          {
            onRun: (r) =>
              console.log(
                `${r.strategy.padEnd(38)} noise=${r.noise} seed=${r.seed}  overall=${(r.truth.overall * 100).toFixed(1)}%  evaluations=${r.evaluations}`,
              ),
          },
        );
        await mkdir(REPORT_DIR, { recursive: true });
        const meta = { mode: backends.mode, startedAt };
        const base = `${REPORT_DIR}/benchmark-${backends.mode}-${runId}`;
        const outputs: Array<["md" | "html" | "json", string]> = [
          ["md", renderBenchmarkReport(result, meta)],
          ["html", renderBenchmarkHtml(result, meta)],
          ["json", JSON.stringify(result, null, 2)],
        ];
        const written: string[] = [];
        for (const [ext, content] of outputs) {
          if (!settings.report.formats.includes(ext)) continue;
          await writeFile(`${base}.${ext}`, content);
          await writeFile(`${REPORT_DIR}/latest-benchmark.${ext}`, content);
          written.push(`${base}.${ext}`);
        }
        console.log(`\nBenchmark reports: ${written.join(", ")}`);
        break;
      }
      case "optimize": {
        const settings = await resolveSettings(values);
        const spec = values.strategy ?? "rules+search-adaptive";
        parseSpec(spec);
        const budget =
          values.budget !== undefined
            ? requireNumber(values.budget, "budget")
            : settings.benchmark.budget;
        const noise = values.noise !== undefined ? requireNumber(values.noise, "noise") : 0;
        const ctx = {
          backends,
          corpus: await loadCorpus(),
          data: await loadTestData(`${DATA_DIR}/golden`),
          tracer,
          deepEvalUrl: env.DEEPEVAL_URL,
          settings,
          perf: {
            budget: settings.performance.budget,
            pricePer1kTokens: settings.performance.pricePer1kTokens ?? env.COST_PER_1K_TOKENS,
          },
        };
        const optEnv = createEnv({
          ctx,
          budget,
          seed: values.seed !== undefined ? requireNumber(values.seed, "seed") : 1,
          noise,
          cache: backends.mode === "offline" ? new Map() : undefined,
        });
        const baseline = applyPatch(BASELINE_CONFIG, settings.baseline);
        const start = perturb(await optEnv.exact(baseline, ctx.data.golden), optEnv.rng, noise);
        console.log(`Strategy ${spec}, budget ${budget} evaluations`);
        const run = await runSpec(spec, optEnv, start);
        const final = await optEnv.exact(run.best.config, run.best.golden);
        for (const st of run.stages)
          console.log(
            `  ${st.strategy.padEnd(18)} ${String(st.evaluations).padStart(3)} evaluations`,
          );
        console.log(
          `Overall ${(start.summary.overall * 100).toFixed(1)}% -> ${(final.summary.overall * 100).toFixed(1)}%  security ${(final.summary.security * 100).toFixed(0)}%  red team ${(final.summary.redteam * 100).toFixed(0)}%  (${optEnv.used()} evaluations)`,
        );
        await mkdir(REPORT_DIR, { recursive: true });
        await writeFile(ACTIVE_CONFIG, `${JSON.stringify(run.best.config, null, 2)}\n`);
        console.log(`Improved config: ${ACTIVE_CONFIG}`);
        break;
      }
      case "review-queue": {
        const config = await loadActiveConfig();
        const settings = await resolveSettings(values);
        const evaluation = await evaluateConfig(backends, settings, env, config);
        const queue = buildQueue(evaluation, new Date().toISOString());
        await mkdir(REPORT_DIR, { recursive: true });
        const file = `${REPORT_DIR}/review-queue.json`;
        await writeFile(file, `${JSON.stringify(queue, null, 2)}\n`);
        console.log(
          `${queue.items.length} proposals waiting for review in ${file}.\n` +
            `Set "decision" to "approve" or "reject" on each, then run: review-apply`,
        );
        break;
      }
      case "eval-metrics": {
        // One evaluation of the active config, written as Prometheus text. With --push-url (or
        // PUSHGATEWAY_URL) it is pushed to a Pushgateway, so scheduled runs can drive alerts.
        const config = await loadActiveConfig();
        const settings = await resolveSettings(values);
        const started = Date.now();
        const evaluation = await evaluateConfig(backends, settings, env, config);
        const configId = createHash("sha256")
          .update(JSON.stringify(config))
          .digest("hex")
          .slice(0, 8);
        const text = renderEvalMetrics({
          summary: evaluation.summary,
          findings: evaluation.findings,
          durationSeconds: (Date.now() - started) / 1000,
          finishedAt: new Date(),
          configId,
        });
        const pushUrl = values["push-url"] ?? process.env.PUSHGATEWAY_URL;
        if (pushUrl) {
          await pushMetrics(pushUrl, "llm-eval-lab-eval", text);
          console.log(
            `Pushed ${text.split("\n").length - 1} lines to ${pushUrl} (overall ${(evaluation.summary.overall * 100).toFixed(1)}%).`,
          );
        } else {
          process.stdout.write(text);
        }
        break;
      }
      case "review-apply": {
        const file = values.file ?? `${REPORT_DIR}/review-queue.json`;
        const queue = JSON.parse(await readFile(file, "utf8")) as Queue;
        const { config, applied, skipped } = applyApproved(await loadActiveConfig(), queue);
        await writeFile(ACTIVE_CONFIG, `${JSON.stringify(config, null, 2)}\n`);
        console.log(
          `Applied ${applied.length} approved proposals (${applied.join(", ") || "none"}); ` +
            `${skipped.length} not approved. New config: ${ACTIVE_CONFIG}`,
        );
        break;
      }
      default:
        console.error(
          "Usage: cli.ts <ingest|serve|simulate|benchmark|optimize|review-queue|review-apply|eval-metrics|golden-from-traces|golden-apply> [--offline]\n" +
            "  simulate: [--settings F] [--rounds N] [--disable-suite a,b] [--only-suite a,b]\n" +
            "            [--min-improvement X] [--format md,html,json]\n" +
            "  benchmark: [--strategies a,b+c] [--budget N] [--seeds N] [--noise 0,0.01] [--target X]\n" +
            "  optimize: [--strategy rules+search-adaptive] [--budget N] [--seed N] [--noise X]\n" +
            "  review-queue: write proposals to review; review-apply: apply the approved ones [--file F]\n" +
            "  golden-*: [--file F] [--limit N]",
        );
        process.exitCode = 2;
    }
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
