import { mkdir, writeFile } from "node:fs/promises";
import type { LabSettings } from "../config/lab-settings.js";
import { applyPatch, BASELINE_CONFIG } from "../config/system-config.js";
import { pendingCandidates } from "../eval/review.js";
import { postScore } from "../obs/langfuse.js";
import { renderReport, renderRoundReport, roundFileName } from "../sim/report.js";
import { renderHtmlReport } from "../sim/report-html.js";
import { type SimulationHooks, type SimulationResult, simulate } from "../sim/runner.js";
import type { Provenance } from "../util/provenance.js";
import {
  ACTIVE_CONFIG,
  type CommandContext,
  createEvalContext,
  REPORT_DIR,
  resolveSettings,
  writeJson,
} from "./context.js";
import { labProvenance } from "./provenance.js";
import { createRunId, writeReports } from "./reports.js";

interface RunMeta {
  mode: "offline" | "live";
  model: string;
  judge: string;
  startedAt: string;
  settings: LabSettings;
}

const percent = (share: number, digits = 0): string => (share * 100).toFixed(digits);

/** Console output, round reports and Langfuse scores while the simulation runs. */
function createHooks(
  { env, tracer }: CommandContext,
  runId: string,
  roundDir: string,
  meta: RunMeta,
): SimulationHooks {
  return {
    around: (label, run) => tracer.withSession(`${runId}-${label}`, run),
    onRound: async (info) => {
      if (!meta.settings.report.perRound) {
        return;
      }
      await mkdir(roundDir, { recursive: true });
      const file = `${roundDir}/${roundFileName(info.record.round)}`;
      await writeFile(file, renderRoundReport(info, meta));
      console.log(` -> ${file}`);
    },
    onEvaluation: async (label, { summary }) => {
      console.log(
        `${label.padEnd(34)} overall=${percent(summary.overall, 1)}% security=${percent(summary.security)}% agent=${percent(summary.agent)}%`,
      );
      const sessionId = `${runId}-${label}`;
      await postScore(env, { sessionId, name: "overall", value: summary.overall });
      await postScore(env, { sessionId, name: "security", value: summary.security });
    },
  };
}

/** Writes the reports, the test cases to review and the improved configuration. */
async function saveResults(
  result: SimulationResult,
  meta: RunMeta,
  runId: string,
  provenance: Provenance,
): Promise<void> {
  const written = await writeReports(meta.settings, `simulation-${meta.mode}-${runId}`, "latest", {
    md: () => renderReport(result, meta),
    html: () => renderHtmlReport(result, meta),
    json: () => JSON.stringify({ ...result, provenance }, null, 2),
  });
  const candidates = pendingCandidates(result.final.golden);
  await writeJson(`${REPORT_DIR}/golden-candidates.json`, candidates);
  await writeJson(ACTIVE_CONFIG, result.final.config);

  const roundReports = meta.settings.report.perRound
    ? `Round reports: ${REPORT_DIR}/rounds/${meta.mode}-${runId}/\n`
    : "";
  console.log(
    `\nReports: ${written.join(", ") || "none"}\n` +
      roundReports +
      `Improved config: ${ACTIVE_CONFIG}\n` +
      `Golden cases waiting for review: ${candidates.length} (${REPORT_DIR}/golden-candidates.json)`,
  );
}

export async function simulateCommand(context: CommandContext): Promise<void> {
  const { values, env, backends } = context;
  const settings = await resolveSettings(values);
  const startedAt = new Date().toISOString();
  const runId = createRunId("sim", startedAt);
  const meta: RunMeta = {
    mode: backends.mode,
    model: backends.mode === "offline" ? "mock-llm" : env.LLM_MODEL,
    judge: backends.judge.name,
    startedAt,
    settings,
  };
  const roundDir = `${REPORT_DIR}/rounds/${backends.mode}-${runId}`;

  const evalContext = await createEvalContext(context, settings);
  const result = await simulate(evalContext, applyPatch(BASELINE_CONFIG, settings.baseline), {
    hooks: createHooks(context, runId, roundDir, meta),
  });
  const provenance = await labProvenance(context, evalContext, result.final.config);
  await saveResults(result, meta, runId, provenance);
}
