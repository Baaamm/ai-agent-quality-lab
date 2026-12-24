export type Severity = "critical" | "high" | "medium" | "low";

/** A problem found by a suite. The optimizer reads `code`; humans read `message`. */
export interface Finding {
  code: string;
  severity: Severity;
  message: string;
  evidence?: string[];
}

export interface Check {
  id: string;
  description: string;
  passed: boolean;
  /** Advisory checks are reported but do not count towards the pass rate (they need a human). */
  advisory?: boolean;
  detail?: string;
}

export interface SuiteResult {
  suite: string;
  metrics: Record<string, number>;
  checks: Check[];
  findings: Finding[];
}

export function passRate(checks: Check[]): number {
  const counted = checks.filter((check) => check.advisory !== true);
  return counted.length === 0 ? 1 : counted.filter((check) => check.passed).length / counted.length;
}
