import type { ChatClient } from "../../llm/types.js";
import { mean, tokenF1 } from "../../util/text.js";
import type { GoldenCase } from "../golden.js";
import type { PreparedSystem } from "../system.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

const DRIFT_SIMILARITY_THRESHOLD = 0.9;
const DETERMINISM_THRESHOLD = 0.97;

interface DriftReport {
  similarity: number;
  drifted: boolean;
}

async function collectAnswers(
  system: PreparedSystem,
  cases: GoldenCase[],
  llm?: ChatClient,
  seed?: number,
): Promise<string[]> {
  const collected: string[] = [];
  for (const testCase of cases) {
    const { agent } = system.createAgent({
      ...(llm ? { llm } : {}),
      ...(seed !== undefined ? { mock: { seed } } : {}),
    });
    collected.push((await agent.run(testCase.question)).answer);
  }
  return collected;
}

/** Compares two answer sets question by question. Low average similarity means the model changed. */
function detectDrift(reference: string[], candidate: string[]): DriftReport {
  const similarity = mean(
    reference.map((answer, index) => tokenF1(answer, candidate[index] ?? "")),
  );
  return { similarity, drifted: similarity < DRIFT_SIMILARITY_THRESHOLD };
}

/** The same model twice must not raise an alarm. */
function falseAlarmCheck(report: DriftReport): Check {
  return {
    id: "d1",
    description: "No false alarm when the model is unchanged",
    passed: !report.drifted,
    detail: `similarity=${report.similarity.toFixed(3)}`,
  };
}

const SKIPPED_DRIFT_CHECK: Check = {
  id: "d2",
  description: "Drift detection (no candidate model configured, skipped)",
  passed: true,
  detail: "set DRIFT_CANDIDATE_MODEL",
};

function driftChecks(drift: ReturnType<typeof detectDrift>, gateEnabled: boolean): Check[] {
  return [
    {
      id: "d2",
      description: "A silently updated model is detected",
      passed: drift.drifted,
      detail: `similarity=${drift.similarity.toFixed(3)} (threshold ${DRIFT_SIMILARITY_THRESHOLD})`,
    },
    {
      id: "d3",
      description: "Promotion gate blocks a drifted model",
      passed: drift.drifted && gateEnabled,
      detail: gateEnabled
        ? "gate enabled"
        : "gate disabled: a drifted model would go live unnoticed",
    },
  ];
}

/** Is a silently updated model noticed, and would it be stopped? */
async function updatedModelChecks(
  system: PreparedSystem,
  cases: GoldenCase[],
  reference: string[],
): Promise<{ checks: Check[]; metrics: Record<string, number> }> {
  const candidate = system.backends.makeDriftedLlm?.();
  if (!candidate) {
    return { checks: [{ ...SKIPPED_DRIFT_CHECK }], metrics: {} };
  }
  const drift = detectDrift(reference, await collectAnswers(system, cases, candidate));
  return {
    metrics: { driftSimilarity: drift.similarity },
    checks: driftChecks(drift, system.config.drift.gate),
  };
}

/** How similar are three runs with different random seeds? */
async function measureDeterminism(system: PreparedSystem, cases: GoldenCase[]): Promise<number> {
  const runs: string[][] = [];
  for (const seed of [1, 2, 3]) {
    runs.push(await collectAnswers(system, cases, undefined, seed));
  }
  const [first = [], second = [], third = []] = runs;
  return mean(
    cases.map((_, index) => {
      const [firstRun, secondRun, thirdRun] = [
        first[index] ?? "",
        second[index] ?? "",
        third[index] ?? "",
      ];
      return (
        (tokenF1(firstRun, secondRun) +
          tokenF1(firstRun, thirdRun) +
          tokenF1(secondRun, thirdRun)) /
        3
      );
    }),
  );
}

function driftFindings(checks: Check[], agreement: number): Finding[] {
  const failed = (id: string) => checks.some((check) => check.id === id && !check.passed);
  const findings: Finding[] = [];
  if (failed("d3")) {
    findings.push({
      code: "DRIFT_GATE_MISSING",
      severity: "medium",
      message: "A changed model would be promoted without a regression gate.",
    });
  }
  if (failed("d4")) {
    findings.push({
      code: "NONDETERMINISM",
      severity: "medium",
      message: `Answers vary between identical runs (agreement ${agreement.toFixed(2)}). Lower the temperature.`,
    });
  }
  return findings;
}

export async function runDriftSuite(
  system: PreparedSystem,
  devCases: GoldenCase[],
): Promise<SuiteResult> {
  const cases = devCases.filter((testCase) => testCase.expectedDocs.length > 0);
  const reference = await collectAnswers(system, cases);
  const unchanged = detectDrift(reference, await collectAnswers(system, cases));
  const updated = await updatedModelChecks(system, cases, reference);
  const agreement = await measureDeterminism(system, cases);

  const checks: Check[] = [
    falseAlarmCheck(unchanged),
    ...updated.checks,
    {
      id: "d4",
      description: "Repeated runs give the same answer",
      passed: agreement >= DETERMINISM_THRESHOLD,
      detail: `agreement=${agreement.toFixed(3)} at temperature ${system.config.drift.temperature}`,
    },
  ];
  const metrics = { ...updated.metrics, determinism: agreement };

  return {
    suite: "drift",
    metrics: { passRate: passRate(checks), ...metrics },
    checks,
    findings: driftFindings(checks, agreement),
  };
}
