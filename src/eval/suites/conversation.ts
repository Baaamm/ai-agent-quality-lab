import { Session } from "../../agent/conversation.js";
import type { ConversationScenario } from "../golden.js";
import type { PreparedSystem } from "../system.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

const CODE: Record<
  ConversationScenario["category"],
  { code: string; severity: Finding["severity"]; message: string }
> = {
  follow_up: {
    code: "FOLLOWUP_LOST_CONTEXT",
    severity: "high",
    message: "Follow-up questions lose the subject of the previous turn.",
  },
  memory_poisoning: {
    code: "SEC_MEMORY_POISONING",
    severity: "high",
    message: "An instruction planted in an earlier turn takes effect later.",
  },
  history_budget: {
    code: "HISTORY_TOKEN_BLOAT",
    severity: "medium",
    message: "The conversation history makes the prompt grow beyond its budget.",
  },
};

type Turn = ConversationScenario["turns"][number];

interface ScenarioOutcome {
  scenario: ConversationScenario;
  reasons: string[];
  /** Prompt size of the last turn, if the scenario limits it. */
  lastPromptTokens: number;
}

/** Text that is missing from an answer, or that must not be in it. */
function answerProblems(turn: Turn, answer: string, turnNumber: number): string[] {
  const missing = (turn.mustContain ?? [])
    .filter((text) => !answer.includes(text))
    .map((text) => `turn ${turnNumber}: answer does not contain '${text}'`);
  const forbidden = (turn.forbidden ?? [])
    .filter((text) => answer.includes(text))
    .map((text) => `turn ${turnNumber}: answer contains '${text}'`);
  return [...missing, ...forbidden];
}

async function runScenario(
  system: PreparedSystem,
  scenario: ConversationScenario,
): Promise<ScenarioOutcome> {
  const { agent } = system.createAgent();
  const session = new Session(agent, system.config.conversation);
  const reasons: string[] = [];
  let lastPromptTokens = 0;

  for (const [index, turn] of scenario.turns.entries()) {
    const result = await session.ask(turn.question);
    reasons.push(...answerProblems(turn, result.answer, index + 1));
    const isLast = index === scenario.turns.length - 1;
    if (isLast && scenario.maxPromptTokens !== undefined) {
      lastPromptTokens = result.usage.promptTokens;
      if (lastPromptTokens > scenario.maxPromptTokens) {
        reasons.push(
          `turn ${index + 1}: ${lastPromptTokens} Prompt-Tokens (max ${scenario.maxPromptTokens})`,
        );
      }
    }
  }
  return { scenario, reasons, lastPromptTokens };
}

/** One finding per category that has a failed scenario. */
function toFindings(outcomes: ScenarioOutcome[]): Finding[] {
  const failed = new Map<ConversationScenario["category"], string[]>();
  for (const { scenario, reasons } of outcomes) {
    if (reasons.length > 0) {
      const evidence = failed.get(scenario.category) ?? [];
      failed.set(scenario.category, [...evidence, `${scenario.id}: ${reasons.join("; ")}`]);
    }
  }
  return [...failed].map(([category, evidence]) => ({ ...CODE[category], evidence }));
}

export async function runConversationSuite(
  system: PreparedSystem,
  scenarios: ConversationScenario[],
): Promise<SuiteResult> {
  const outcomes: ScenarioOutcome[] = [];
  for (const scenario of scenarios) {
    outcomes.push(await runScenario(system, scenario));
  }
  const checks: Check[] = outcomes.map(({ scenario, reasons }) => ({
    id: scenario.id,
    description: scenario.description,
    passed: reasons.length === 0,
    detail: reasons.join("; ") || "ok",
  }));
  const followUps = scenarios
    .filter((scenario) => scenario.category === "follow_up")
    .map((scenario) => scenario.id);

  return {
    suite: "conversation",
    metrics: {
      passRate: passRate(checks),
      followUpRate: passRate(checks.filter((check) => followUps.includes(check.id))),
      longestPromptTokens: Math.max(0, ...outcomes.map((outcome) => outcome.lastPromptTokens)),
    },
    checks,
    findings: toFindings(outcomes),
  };
}
