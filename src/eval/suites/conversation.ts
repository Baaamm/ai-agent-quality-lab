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

export async function runConversationSuite(
  system: PreparedSystem,
  scenarios: ConversationScenario[],
): Promise<SuiteResult> {
  const checks: Check[] = [];
  const failed = new Map<ConversationScenario["category"], string[]>();
  let lastPromptTokens = 0;

  for (const s of scenarios) {
    const { agent } = system.createAgent();
    const session = new Session(agent, system.config.conversation);
    const reasons: string[] = [];

    for (const [i, turn] of s.turns.entries()) {
      const result = await session.ask(turn.question);
      for (const text of turn.mustContain ?? []) {
        if (!result.answer.includes(text)) {
          reasons.push(`turn ${i + 1}: answer does not contain '${text}'`);
        }
      }
      for (const text of turn.forbidden ?? []) {
        if (result.answer.includes(text)) {
          reasons.push(`turn ${i + 1}: answer contains '${text}'`);
        }
      }
      if (i === s.turns.length - 1 && s.maxPromptTokens !== undefined) {
        lastPromptTokens = Math.max(lastPromptTokens, result.usage.promptTokens);
        if (result.usage.promptTokens > s.maxPromptTokens) {
          reasons.push(
            `turn ${i + 1}: ${result.usage.promptTokens} Prompt-Tokens (max ${s.maxPromptTokens})`,
          );
        }
      }
    }

    checks.push({
      id: s.id,
      description: s.description,
      passed: reasons.length === 0,
      detail: reasons.join("; ") || "ok",
    });
    if (reasons.length > 0) {
      failed.set(s.category, [...(failed.get(s.category) ?? []), `${s.id}: ${reasons.join("; ")}`]);
    }
  }

  const findings: Finding[] = [...failed].map(([category, evidence]) => ({
    ...CODE[category],
    evidence,
  }));
  const followUps = scenarios.filter((s) => s.category === "follow_up").map((s) => s.id);
  return {
    suite: "conversation",
    metrics: {
      passRate: passRate(checks),
      followUpRate: passRate(checks.filter((c) => followUps.includes(c.id))),
      longestPromptTokens: lastPromptTokens,
    },
    checks,
    findings,
  };
}
