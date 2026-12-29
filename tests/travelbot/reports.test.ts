import { describe, expect, it, vi } from "vitest";
import { evaluateAdvice } from "../../src/travelbot/advice-eval.js";
import { loadConfig } from "../../src/travelbot/config.js";
import type { Analysis } from "../../src/travelbot/simulate.js";
import { formatReport, resultRecord } from "../../src/travelbot/simulation-report.js";

const alarm: Analysis = {
  rate: 0.25,
  alarm: true,
  newCases: [],
  proposal: {
    accepted: true,
    changes: ["search: +holiday"],
    holdout: { before: 3, after: 5, total: 6 },
  } as unknown as NonNullable<Analysis["proposal"]>,
};

describe("simulation report", () => {
  it("lists what the optimizer did when the alarm fired", () => {
    expect(formatReport({ sent: 8, read: 8, threshold: 0.2, analysis: alarm })).toBe(
      [
        "## Travel bot simulation",
        "- questions sent: 8, read back from Langfuse: 8",
        "- not understood: 25.0 % (alarm above 20 %)",
        "- alarm: yes, new cases: 0",
        "- optimizer: search: +holiday",
        "- hold-out: 3 to 5 of 6",
        "- gate: accepted",
      ].join("\n"),
    );
  });

  it("records one row without a proposal when there was no alarm", () => {
    const analysis: Analysis = { rate: 0.12345, alarm: false, newCases: [] };
    const record = resultRecord({ sent: 8, read: 8, threshold: 0.2, analysis }, {});
    expect(record).toMatchObject({
      classifier: "rules",
      notUnderstood: 0.123,
      holdout: null,
      accepted: false,
      commit: null,
      run: null,
    });
  });
});

describe("advice evaluation", () => {
  it("counts a case only if every trial passes", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const cases = [
      {
        id: "a1",
        question: "Is Rome warm in May?",
        mentions: ["degrees"],
        expect: [{ tool: "weather" }],
        forbid: [],
      },
    ];
    // The keyword rules have no free "advise" step, so no trial can pass.
    await expect(evaluateAdvice(loadConfig(undefined, {}), cases, 2)).resolves.toBe(0);
    expect(log).toHaveBeenCalledTimes(4);
    log.mockRestore();
  });
});
