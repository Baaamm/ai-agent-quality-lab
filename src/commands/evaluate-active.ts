import { evaluate } from "../sim/evaluate.js";
import {
  type CommandContext,
  createEvalContext,
  loadActiveConfig,
  resolveSettings,
} from "./context.js";

/** One evaluation of the configuration that is currently active. Runs without a tracer. */
export async function evaluateActiveConfig(context: CommandContext) {
  const config = await loadActiveConfig();
  const settings = await resolveSettings(context.values);
  const { tracer: _unused, ...evalContext } = await createEvalContext(context, settings);
  const evaluation = await evaluate(evalContext, config, evalContext.data.golden);
  return { config, evaluation };
}
