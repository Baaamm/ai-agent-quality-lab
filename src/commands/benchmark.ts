import type { LabSettings } from "../config/lab-settings.js";
import { applyPatch, BASELINE_CONFIG } from "../config/system-config.js";
import { runBenchmark } from "../sim/benchmark.js";
import { renderBenchmarkHtml, renderBenchmarkReport } from "../sim/benchmark-report.js";
import { parseSpec } from "../sim/strategies/index.js";
import {
  type CliValues,
  type CommandContext,
  createEvalContext,
  optionalNumber,
  requireNumber,
  resolveSettings,
  splitList,
} from "./context.js";
import { labProvenance } from "./provenance.js";
import { createRunId, writeReports } from "./reports.js";

/** Command-line options win over the settings file. */
function benchmarkOptions(values: CliValues, settings: LabSettings) {
  const defaults = settings.benchmark;
  const strategies = splitList(values.strategies);
  const noise =
    values.noise === undefined
      ? defaults.noise
      : splitList(values.noise).map((level) => requireNumber(level, "noise"));
  return {
    strategies: strategies.length > 0 ? strategies : defaults.strategies,
    seeds: optionalNumber(values.seeds, "seeds") ?? defaults.seeds,
    budget: optionalNumber(values.budget, "budget") ?? defaults.budget,
    noise,
    target: optionalNumber(values.target, "target") ?? defaults.target,
  };
}

function announce(options: ReturnType<typeof benchmarkOptions>, mode: "offline" | "live"): void {
  const { strategies, seeds, noise, budget } = options;
  const runs = strategies.length * seeds * noise.length;
  const warning =
    mode === "offline"
      ? ""
      : `\nLive mode: up to ${runs * budget} full evaluations against real models. This can take a long time and cost money.`;
  console.log(
    `Benchmark: ${strategies.length} strategies x ${seeds} seeds x ${noise.length} noise levels = ${runs} runs, up to ${budget} evaluations each${warning}`,
  );
}

export async function benchmarkCommand(context: CommandContext): Promise<void> {
  const { values, backends } = context;
  const settings = await resolveSettings(values);
  const options = benchmarkOptions(values, settings);
  for (const spec of options.strategies) {
    parseSpec(spec);
  }
  announce(options, backends.mode);

  const startedAt = new Date().toISOString();
  const runId = createRunId("bench", startedAt);
  // The benchmark runs without a tracer: thousands of evaluations would flood Langfuse.
  const { tracer: _unused, ...evalContext } = await createEvalContext(context, settings);
  const result = await runBenchmark(
    evalContext,
    { ...options, baseline: applyPatch(BASELINE_CONFIG, settings.baseline) },
    {
      onRun: (run) =>
        console.log(
          `${run.strategy.padEnd(38)} noise=${run.noise} seed=${run.seed}  overall=${(run.truth.overall * 100).toFixed(1)}%  evaluations=${run.evaluations}`,
        ),
    },
  );

  const meta = { mode: backends.mode, startedAt };
  const baseline = applyPatch(BASELINE_CONFIG, settings.baseline);
  const provenance = await labProvenance(context, evalContext, baseline);
  const written = await writeReports(
    settings,
    `benchmark-${backends.mode}-${runId}`,
    "latest-benchmark",
    {
      md: () => renderBenchmarkReport(result, meta),
      html: () => renderBenchmarkHtml(result, meta),
      json: () => JSON.stringify({ ...result, provenance }, null, 2),
    },
  );
  console.log(`\nBenchmark reports: ${written.join(", ")}`);
}
