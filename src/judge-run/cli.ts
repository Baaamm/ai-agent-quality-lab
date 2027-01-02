/** A small local model answers the golden questions, a larger hosted model grades the answers. */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { DATA_DIR, loadActiveConfig, loadCorpus, REPORT_DIR } from "../commands/context.js";
import { loadTestData } from "../eval/golden.js";
import { createOfflineBackends, prepareSystem } from "../eval/system.js";
import { HttpLlmClient } from "../llm/http-client.js";
import { SingleCallJudge } from "./grader.js";
import { PacedClient } from "./paced-client.js";
import { type JudgeReport, renderReport } from "./report.js";
import { controlSchema, gradeAnswers, gradeControls } from "./run.js";

const envSchema = z.object({
  GROQ_API_KEY: z.string().min(1, "GROQ_API_KEY is missing"),
  GROQ_BASE_URL: z.string().default("https://api.groq.com/openai/v1"),
  JUDGE_RUN_MODEL: z.string().default("openai/gpt-oss-120b"),
  OLLAMA_BASE_URL: z.string().default("http://127.0.0.1:11434/v1"),
  ANSWER_MODEL: z.string().default("qwen2.5:1.5b"),
  GITHUB_SHA: z.string().optional(),
});
type JudgeEnv = z.infer<typeof envSchema>;

/** Documents and search run in memory; only the answers come from a real model. */
async function prepareAssistant(env: JudgeEnv) {
  const model = new HttpLlmClient({ baseUrl: env.OLLAMA_BASE_URL, model: env.ANSWER_MODEL });
  const backends = { ...createOfflineBackends(), makeLlm: () => model };
  return prepareSystem(backends, await loadCorpus(), await loadActiveConfig());
}

function createJudge(env: JudgeEnv) {
  const client = new PacedClient(
    new HttpLlmClient({
      baseUrl: env.GROQ_BASE_URL,
      apiKey: env.GROQ_API_KEY,
      model: env.JUDGE_RUN_MODEL,
      maxRetries: 0,
    }),
  );
  return { client, judge: new SingleCallJudge(client, env.JUDGE_RUN_MODEL) };
}

async function loadControls() {
  const file = await readFile(`${DATA_DIR}/golden/judge-controls.json`, "utf8");
  return z.array(controlSchema).parse(JSON.parse(file));
}

async function writeReport(report: JudgeReport): Promise<void> {
  await mkdir(REPORT_DIR, { recursive: true });
  await writeFile(`${REPORT_DIR}/judge-live.json`, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(`${REPORT_DIR}/judge-live.md`, renderReport(report));
}

async function main(): Promise<void> {
  const env = envSchema.parse(process.env);
  const { golden } = await loadTestData(`${DATA_DIR}/golden`);
  const { client, judge } = createJudge(env);
  // The controls come first: if the judge fails on them, the rest means little.
  const controls = await gradeControls(judge, await loadControls(), golden);
  const answers = await gradeAnswers(await prepareAssistant(env), judge, golden);
  await writeReport({
    createdAt: new Date().toISOString(),
    commit: env.GITHUB_SHA ?? null,
    answerModel: env.ANSWER_MODEL,
    judgeModel: env.JUDGE_RUN_MODEL,
    judgeRequests: client.requests,
    answers,
    controls,
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
