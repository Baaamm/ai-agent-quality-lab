import { mkdir, writeFile } from "node:fs/promises";
import type { LabSettings } from "../config/lab-settings.js";
import { REPORT_DIR } from "./context.js";

type Format = "md" | "html" | "json";

/**
 * Writes each requested format twice: under the run's own name and as "latest".
 * Returns the files of this run.
 */
export async function writeReports(
  settings: LabSettings,
  runName: string,
  latestName: string,
  contents: Record<Format, () => string>,
): Promise<string[]> {
  await mkdir(REPORT_DIR, { recursive: true });
  const written: string[] = [];
  for (const format of ["md", "html", "json"] as const) {
    if (!settings.report.formats.includes(format)) {
      continue;
    }
    const content = contents[format]();
    const file = `${REPORT_DIR}/${runName}.${format}`;
    await writeFile(file, content);
    await writeFile(`${REPORT_DIR}/${latestName}.${format}`, content);
    written.push(file);
  }
  return written;
}

/** A sortable id from a timestamp, for example "sim-20261224130237". */
export function createRunId(prefix: string, startedAt: string): string {
  return `${prefix}-${startedAt.replace(/[^0-9]/g, "").slice(0, 14)}`;
}
