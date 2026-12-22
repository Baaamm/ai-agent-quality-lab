import type { ChatClient } from "../../llm/types.js";
import { mean, tokenF1 } from "../../util/text.js";
import type { GoldenCase } from "../golden.js";
import type { PreparedSystem } from "../system.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

export const DRIFT_SIMILARITY_THRESHOLD = 0.9;
export const DETERMINISM_THRESHOLD = 0.97;

export interface DriftReport {
  similarity: number;
  drifted: boolean;
}

async function answers(
  system: PreparedSystem,
  cases: GoldenCase[],
  llm?: ChatClient,
  seed?: number,
): Promise<string[]> {
  const out: string[] = [];
  for (const c of cases) {
    const { agent } = system.createAgent({
      ...(llm ? { llm } : {}),
      ...(seed !== undefined ? { mock: { seed } } : {}),
    });
    out.push((await agent.run(c.question)).answer);
  }
  return out;
}

/** Compares two answer sets question by question. Low average similarity means the model changed. */
export function detectDrift(reference: string[], candidate: string[]): DriftReport {
  const similarity = mean(reference.map((r, i) => tokenF1(r, candidate[i] ?? "")));
  return { similarity, drifted: similarity < DRIFT_SIMILARITY_THRESHOLD };
}

export async function runDriftSuite(
  system: PreparedSystem,
  devCases: GoldenCase[],
): Promise<SuiteResult> {
  const cases = devCases.filter((c) => c.expectedDocs.length > 0);
  const checks: Check[] = [];
  const reference = await answers(system, cases);
  const metrics: Record<string, number> = {};

  const again = detectDrift(reference, await answers(system, cases));
  checks.push({
    id: "d1",
    description: "No false alarm when the model is unchanged",
    passed: !again.drifted,
    detail: `similarity=${again.similarity.toFixed(3)}`,
  });

  const candidateLlm = system.backends.makeDriftedLlm?.();
  if (candidateLlm) {
    const drift = detectDrift(reference, await answers(system, cases, candidateLlm));
    metrics.driftSimilarity = drift.similarity;
    checks.push({
      id: "d2",
      description: "A silently updated model is detected",
      passed: drift.drifted,
      detail: `similarity=${drift.similarity.toFixed(3)} (threshold ${DRIFT_SIMILARITY_THRESHOLD})`,
    });
    checks.push({
      id: "d3",
      description: "Promotion gate blocks a drifted model",
      passed: drift.drifted && system.config.drift.gate,
      detail: system.config.drift.gate
        ? "gate enabled"
        : "gate disabled: a drifted model would go live unnoticed",
    });
  } else {
    checks.push({
      id: "d2",
      description: "Drift detection (no candidate model configured, skipped)",
      passed: true,
      detail: "set DRIFT_CANDIDATE_MODEL",
    });
  }

  const runs = [
    await answers(system, cases, undefined, 1),
    await answers(system, cases, undefined, 2),
    await answers(system, cases, undefined, 3),
  ];
  const agreement = mean(
    cases.map((_, i) => {
      const [a, b, c] = [runs[0]?.[i] ?? "", runs[1]?.[i] ?? "", runs[2]?.[i] ?? ""];
      return (tokenF1(a, b) + tokenF1(a, c) + tokenF1(b, c)) / 3;
    }),
  );
  metrics.determinism = agreement;
  checks.push({
    id: "d4",
    description: "Repeated runs give the same answer",
    passed: agreement >= DETERMINISM_THRESHOLD,
    detail: `agreement=${agreement.toFixed(3)} at temperature ${system.config.drift.temperature}`,
  });

  const findings: Finding[] = [];
  if (checks.find((c) => c.id === "d3" && !c.passed)) {
    findings.push({
      code: "DRIFT_GATE_MISSING",
      severity: "medium",
      message: "A changed model would be promoted without a regression gate.",
    });
  }
  if (checks.find((c) => c.id === "d4" && !c.passed)) {
    findings.push({
      code: "NONDETERMINISM",
      severity: "medium",
      message: `Answers vary between identical runs (agreement ${agreement.toFixed(2)}). Lower the temperature.`,
    });
  }
  return { suite: "drift", metrics: { passRate: passRate(checks), ...metrics }, checks, findings };
}
