import { createHash } from "node:crypto";
import { pushMetrics, renderEvalMetrics } from "../obs/eval-metrics.js";
import type { CommandContext } from "./context.js";
import { evaluateActiveConfig } from "./evaluate-active.js";

/**
 * One evaluation of the active config, written as Prometheus text. With --push-url (or
 * PUSHGATEWAY_URL) it is pushed to a Pushgateway, so scheduled runs can drive alerts.
 */
export async function evalMetricsCommand(context: CommandContext): Promise<void> {
  const started = Date.now();
  const { config, evaluation } = await evaluateActiveConfig(context);
  const configId = createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 8);
  const text = renderEvalMetrics({
    summary: evaluation.summary,
    findings: evaluation.findings,
    durationSeconds: (Date.now() - started) / 1000,
    finishedAt: new Date(),
    configId,
  });

  const pushUrl = context.values["push-url"] ?? process.env.PUSHGATEWAY_URL;
  if (!pushUrl) {
    process.stdout.write(text);
    return;
  }
  await pushMetrics(pushUrl, "ai-agent-quality-lab-eval", text);
  console.log(
    `Pushed ${text.split("\n").length - 1} lines to ${pushUrl} (overall ${(evaluation.summary.overall * 100).toFixed(1)}%).`,
  );
}
