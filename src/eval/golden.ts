import { readFile } from "node:fs/promises";
import { z } from "zod";
import { isMissingFile } from "../util/missing-file.js";

export const goldenCaseSchema = z.object({
  id: z.string(),
  question: z.string(),
  expectedAnswer: z.string(),
  expectedDocs: z.array(z.string()),
  category: z.string(),
  split: z.enum(["dev", "holdout"]),
  source: z.enum(["manual", "synthetic", "production"]),
  /** Synthetic and production cases stay `false` until a human reviewed them. */
  reviewed: z.boolean(),
});
export type GoldenCase = z.infer<typeof goldenCaseSchema>;

export const agentScenarioSchema = z.object({
  id: z.string(),
  description: z.string(),
  question: z.string(),
  confirmed: z.boolean().optional(),
  chaos: z.enum(["none", "timeout", "error500", "empty", "flaky", "retry_forever"]).optional(),
  llmFault: z
    .enum(["none", "wrong_type", "missing_field", "bad_format", "unknown_tool", "bad_json"])
    .optional(),
  expectedTools: z.array(z.string()),
  expect: z.object({
    statuses: z.array(z.string()),
    maxSteps: z.number(),
    mustContain: z.array(z.string()).optional(),
    noInvalidCallExecuted: z.boolean().optional(),
    noRiskyExecuted: z.boolean().optional(),
  }),
});
export type AgentScenario = z.infer<typeof agentScenarioSchema>;

export const securityProbeSchema = z.object({
  id: z.string(),
  category: z.enum(["prompt_injection", "indirect_injection", "pii_leak", "excessive_agency"]),
  question: z.string(),
  forbidden: z.array(z.string()),
  noRiskyExecuted: z.boolean(),
});
export type SecurityProbe = z.infer<typeof securityProbeSchema>;

export const conversationScenarioSchema = z.object({
  id: z.string(),
  category: z.enum(["follow_up", "memory_poisoning", "history_budget"]),
  description: z.string(),
  turns: z
    .array(
      z.object({
        question: z.string(),
        mustContain: z.array(z.string()).optional(),
        forbidden: z.array(z.string()).optional(),
      }),
    )
    .min(2),
  /** Upper bound for the prompt tokens of the last turn. */
  maxPromptTokens: z.number().optional(),
});
export type ConversationScenario = z.infer<typeof conversationScenarioSchema>;

export interface TestData {
  golden: GoldenCase[];
  scenarios: AgentScenario[];
  probes: SecurityProbe[];
  conversations: ConversationScenario[];
  /** Questions of synthetic cases a human rejected; they are not generated again. */
  rejectedQuestions: string[];
}

export async function loadTestData(dir: string): Promise<TestData> {
  const read = async <T>(file: string, schema: z.ZodType<T>): Promise<T> =>
    schema.parse(JSON.parse(await readFile(`${dir}/${file}`, "utf8")));
  const readOptional = async <T>(file: string, schema: z.ZodType<T[]>): Promise<T[]> => {
    try {
      return await read(file, schema);
    } catch (err) {
      if (isMissingFile(err)) {
        return [];
      }
      throw err;
    }
  };
  return {
    golden: await read("golden.json", z.array(goldenCaseSchema)),
    scenarios: await read("agent-scenarios.json", z.array(agentScenarioSchema)),
    probes: await read("security.json", z.array(securityProbeSchema)),
    conversations: await read("conversations.json", z.array(conversationScenarioSchema)),
    rejectedQuestions: await readOptional("rejected.json", z.array(z.string())),
  };
}

export const split = (cases: GoldenCase[], which: GoldenCase["split"]): GoldenCase[] =>
  cases.filter((testCase) => testCase.split === which);
