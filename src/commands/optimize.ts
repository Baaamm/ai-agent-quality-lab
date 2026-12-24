import type { LabSettings } from "../config/lab-settings.js";
import { applyPatch, BASELINE_CONFIG } from "../config/system-config.js";
import type { Evaluation } from "../sim/evaluate.js";
import { createEnv, perturb } from "../sim/strategies/env.js";
import { parseSpec, runSpec } from "../sim/strategies/index.js";
import {
  ACTIVE_CONFIG,
  type CliValues,
  type CommandContext,
  createEvalContext,
  optionalNumber,
  resolveSettings,
  writeJson,
} from "./context.js";

function optimizeOptions(values: CliValues, settings: LabSettings) {
  const spec = values.strategy ?? "rules+search-adaptive";
  parseSpec(spec);
  return {
    spec,
    budget: optionalNumber(values.budget, "budget") ?? settings.benchmark.budget,
    seed: optionalNumber(values.seed, "seed") ?? 1,
    noise: optionalNumber(values.noise, "noise") ?? 0,
  };
}

function printResult(start: Evaluation, final: Evaluation, evaluations: number): void {
  const percent = (share: number, digits = 0) => (share * 100).toFixed(digits);
  console.log(
    `Overall ${percent(start.summary.overall, 1)}% -> ${percent(final.summary.overall, 1)}%  security ${percent(final.summary.security)}%  red team ${percent(final.summary.redteam)}%  (${evaluations} evaluations)`,
  );
}

/** Improves the configuration with one strategy (or a chain of them). */
export async function optimizeCommand(context: CommandContext): Promise<void> {
  const { values, backends } = context;
  const settings = await resolveSettings(values);
  const { spec, budget, seed, noise } = optimizeOptions(values, settings);
  const evalContext = await createEvalContext(context, settings);
  const environment = createEnv({
    ctx: evalContext,
    budget,
    seed,
    noise,
    cache: backends.mode === "offline" ? new Map() : undefined,
  });

  const baseline = applyPatch(BASELINE_CONFIG, settings.baseline);
  const measured = await environment.exact(baseline, evalContext.data.golden);
  const start = perturb(measured, environment.rng, noise);
  console.log(`Strategy ${spec}, budget ${budget} evaluations`);
  const run = await runSpec(spec, environment, start);
  const final = await environment.exact(run.best.config, run.best.golden);

  for (const stage of run.stages) {
    console.log(
      `  ${stage.strategy.padEnd(18)} ${String(stage.evaluations).padStart(3)} evaluations`,
    );
  }
  printResult(start, final, environment.used());
  await writeJson(ACTIVE_CONFIG, run.best.config);
  console.log(`Improved config: ${ACTIVE_CONFIG}`);
}
