import type { Proposal, Rule, RuleContext } from "./types.js";

function stopLoops({ config, codes, has }: RuleContext): Proposal | undefined {
  if (has("LOOP_NOT_STOPPED", "COST_RUNAWAY") && !config.guardrails.loopDetection) {
    return {
      id: "guardrail:loop",
      title: "Guardrail: loop detection and a step limit of 8",
      rationale: "The same call with the same result three times in a row is a loop.",
      findings: ["LOOP_NOT_STOPPED", "COST_RUNAWAY"].filter((code) => codes.has(code)),
      kind: "config",
      patch: { guardrails: { loopDetection: true, maxSteps: 8 } },
    };
  }
  return undefined;
}

function validateToolCalls({ config, has }: RuleContext): Proposal | undefined {
  if (has("INVALID_CALLS_EXECUTED") && !config.guardrails.schemaValidation) {
    return {
      id: "guardrail:schema",
      title: "Guardrail: validate tool arguments and allow only listed tools",
      rationale:
        "Invalid arguments are returned to the model for repair instead of reaching the tool.",
      findings: ["INVALID_CALLS_EXECUTED"],
      kind: "config",
      patch: { guardrails: { schemaValidation: true, toolAllowlist: true } },
    };
  }
  return undefined;
}

function retryFailedTools({ config, has }: RuleContext): Proposal | undefined {
  if (has("TOOL_FAILURES_NOT_HANDLED") && config.guardrails.toolRetries === 0) {
    return {
      id: "guardrail:retries",
      title: "Guardrail: retry transient tool errors twice",
      rationale: "Flaky upstream errors should not reach the model.",
      findings: ["TOOL_FAILURES_NOT_HANDLED"],
      kind: "config",
      patch: { guardrails: { toolRetries: 2 } },
    };
  }
  return undefined;
}

export const TOOLS_RULES: Rule[] = [stopLoops, validateToolCalls, retryFailedTools];
