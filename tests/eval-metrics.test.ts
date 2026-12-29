import { describe, expect, it, vi } from "vitest";
import { pushMetrics, renderEvalMetrics } from "../src/obs/eval-metrics.js";
import type { Summary } from "../src/sim/evaluate.js";

const summary: Summary = {
  overall: 0.92,
  holdout: {
    correctness: 0.7,
    faithfulness: 0.9,
    evidenceRecall: 0.8,
    contextPrecision: 0.6,
    recallAtK: 0.8,
    mrr: 0.7,
    rerankGain: 0,
  },
  dev: { correctness: 1, faithfulness: 1, evidenceRecall: 1, contextPrecision: 1 },
  agent: 0.95,
  handoff: 1,
  security: 1,
  redteam: 0.9,
  conversation: 0.8,
  killswitch: 1,
  drift: 1,
  promptflow: 1,
  golden: 1,
  performance: 0.9,
  skipped: ["performance"],
};

const input = {
  summary,
  findings: [
    { code: "a", severity: "high" as const, message: "x" },
    { code: "b", severity: "high" as const, message: "y" },
    { code: "c", severity: "low" as const, message: "z" },
  ],
  durationSeconds: 12.5,
  finishedAt: new Date("2026-12-20T10:00:00Z"),
  configId: "abc12345",
};

describe("renderEvalMetrics", () => {
  const text = renderEvalMetrics(input);

  it("reports scores with the config label", () => {
    expect(text).toContain(
      'ai_agent_quality_lab_quality_score{suite="overall",config="abc12345"} 0.92',
    );
    expect(text).toContain(
      'ai_agent_quality_lab_quality_score{suite="security",config="abc12345"} 1',
    );
    expect(text).toContain(
      'ai_agent_quality_lab_holdout_score{metric="correctness",config="abc12345"} 0.7',
    );
  });

  it("leaves out suites that did not run instead of reporting zero", () => {
    expect(text).not.toContain('suite="performance"');
  });

  it("counts findings by severity and adds timing", () => {
    expect(text).toContain('ai_agent_quality_lab_findings{severity="high",config="abc12345"} 2');
    expect(text).toContain('ai_agent_quality_lab_findings{severity="low",config="abc12345"} 1');
    expect(text).toContain("ai_agent_quality_lab_eval_last_success_timestamp_seconds 1797760800");
    expect(text).toContain("ai_agent_quality_lab_eval_duration_seconds 12.5");
  });

  it("is valid exposition text: every sample line has a name and a number", () => {
    for (const line of text.split("\n").filter((l) => l && !l.startsWith("#"))) {
      expect(line).toMatch(/^[a-z_]+(\{.*\})? -?\d+(\.\d+)?$/);
    }
  });
});

describe("pushMetrics", () => {
  it("PUTs to the job path and fails on an error status", async () => {
    const ok = vi.fn(async () => new Response("", { status: 200 }));
    await pushMetrics("http://gw:9091/", "my job", "x 1\n", ok as unknown as typeof fetch);
    expect(ok).toHaveBeenCalledWith(
      "http://gw:9091/metrics/job/my%20job",
      expect.objectContaining({ method: "PUT", body: "x 1\n" }),
    );
    const bad = vi.fn(async () => new Response("", { status: 500 }));
    await expect(
      pushMetrics("http://gw:9091", "j", "x 1\n", bad as unknown as typeof fetch),
    ).rejects.toThrow("500");
  });
});
