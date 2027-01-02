import { parseArgs } from "node:util";
import { z } from "zod";
import { loadConfig } from "../travelbot/config.js";
import { CasesSchema } from "../travelbot/evaluate.js";
import { systemPrompt } from "../travelbot/prompt.js";
import { classifyWithOllama } from "../travelbot/understand.js";
import { parseNumber, parseShare } from "../util/number.js";
import { buildProvenance, contentHash, ollamaDigest, type Provenance } from "../util/provenance.js";
import {
  agreement,
  buildFewShotSystem,
  type Contender,
  type ContenderResult,
  decideGate,
  formatTable,
  openPoints,
  scoreContender,
} from "./evaluate.js";
import {
  ProposalsSchema,
  QuestionsSchema,
  readJson,
  readLabeledChat,
  readReviewed,
  writeJson,
  writeJsonl,
} from "./files.js";
import { LabelStudioClient, toTask } from "./label-studio.js";
import { MlflowClient } from "./mlflow.js";
import { PATHS } from "./paths.js";
import { proposeLabels } from "./propose.js";
import { buildDataset, toChatExample } from "./split.js";
import { deriveTestSet } from "./testset.js";
import { isTrainingLabel, type LabeledText } from "./types.js";
import { modelVoter, rulesVoter } from "./voters.js";

const OLLAMA_URL = process.env.OLLAMA_BASE_URL ?? "http://localhost:11434";

/** Training, evaluation and the bot read the same instructions from the committed config. */
const botPrompt = (): string => systemPrompt(loadConfig().ollamaInstructions);

function labelStudio(): LabelStudioClient {
  return new LabelStudioClient({
    baseUrl: process.env.LABEL_STUDIO_URL ?? "http://127.0.0.1:8080",
    // Same default as training/docker-compose.yml. Local demo only, change both for anything else.
    token: process.env.LABEL_STUDIO_TOKEN ?? "local-only-token",
    scheme: process.env.LABEL_STUDIO_TOKEN_SCHEME === "Bearer" ? "Bearer" : "Token",
  });
}

function readTestSet(): LabeledText[] {
  const cases = readJson(PATHS.cases, CasesSchema);
  return deriveTestSet(cases).examples;
}

async function label(options: { model: string | undefined }): Promise<void> {
  const questions = readJson(PATHS.questions, QuestionsSchema);
  const voters = {
    rules: rulesVoter(loadConfig()),
    ...(options.model
      ? { model: modelVoter({ baseUrl: OLLAMA_URL, model: options.model, system: botPrompt() }) }
      : {}),
  };
  const proposals = await proposeLabels(questions, voters);
  writeJson(PATHS.proposals, proposals);
  const review = proposals.filter((proposal) => proposal.status === "review").length;
  console.log(
    `${proposals.length} questions: ${proposals.length - review} agreed, ${review} need a look.`,
  );
}

async function reviewImport(options: { all: boolean }): Promise<void> {
  const proposals = readJson(PATHS.proposals, ProposalsSchema);
  const selected = proposals.filter((proposal) => options.all || proposal.status === "review");
  const client = labelStudio();
  const projectId = await client.ensureProject();
  const imported = await client.importNewTasks(projectId, selected.map(toTask));
  writeJson(PATHS.labelStudioProject, { projectId });
  console.log(`Sent ${imported} new tasks to Label Studio project ${projectId}.`);
}

async function reviewExport(): Promise<void> {
  const { projectId } = readJson(PATHS.labelStudioProject, z.object({ projectId: z.number() }));
  const reviewed = await labelStudio().exportAnnotations(projectId);
  writeJson(PATHS.reviewed, reviewed);
  console.log(`Exported ${reviewed.length} reviewed messages.`);
}

function buildData(options: {
  acceptUnreviewed: boolean;
  validationShare: number;
  seed: number;
}): void {
  const testSet = readTestSet();
  const system = botPrompt();
  const { split, report } = buildDataset({
    proposals: readJson(PATHS.proposals, ProposalsSchema),
    reviewed: readReviewed(PATHS.reviewed),
    testTexts: testSet.map((example) => example.text),
    ...options,
  });
  writeJsonl(
    PATHS.train,
    split.train.map((example) => toChatExample(system, example)),
  );
  writeJsonl(
    PATHS.validation,
    split.validation.map((example) => toChatExample(system, example)),
  );
  writeJsonl(
    PATHS.test,
    testSet.map((example) => toChatExample(system, example)),
  );
  writeJson(PATHS.dataReport, report);
  console.log(JSON.stringify(report, null, 2));
  if (report.waitingForReview > 0) {
    console.warn(`${report.waitingForReview} messages are left out until they are reviewed.`);
  }
}

function ollamaContender(name: string, model: string, system = botPrompt()): Contender {
  return {
    name,
    classify: (text) => classifyWithOllama({ baseUrl: OLLAMA_URL, model, system }, text),
  };
}

function rulesContender(): Contender {
  const config = loadConfig();
  const understand = rulesVoter(config);
  return {
    name: "keyword rules",
    classify: async (text) => {
      const intent = await understand(text);
      if (!isTrainingLabel(intent)) {
        throw new Error("rules gave no intent");
      }
      return intent;
    },
  };
}

async function logToMlflow(results: readonly ContenderResult[]): Promise<void> {
  const runInfo = readJson(PATHS.runInfo, z.object({ runId: z.string() }));
  const mlflowUrl = process.env.MLFLOW_TRACKING_URI ?? "http://127.0.0.1:5000";
  const metrics = Object.fromEntries(
    results.map((result) => [
      `test_accuracy.${result.name.replace(/[^a-z0-9]+/gi, "_")}`,
      result.accuracy,
    ]),
  );
  await new MlflowClient(mlflowUrl).logMetrics(runInfo.runId, metrics);
  console.log(`Logged test accuracies to MLflow run ${runInfo.runId}.`);
}

/** What the gate result was measured with. The seed and the training data come from train.py. */
async function evalProvenance(
  testSet: readonly LabeledText[],
  [baseModel, tunedModel]: [string, string],
): Promise<Provenance> {
  const runInfo = readJson(
    PATHS.runInfo,
    z.object({ seed: z.number().optional(), trainSha256: z.string().optional() }),
  );
  const models = [
    { role: "base", name: baseModel },
    { role: "tuned", name: tunedModel },
  ];
  return buildProvenance({
    seed: runInfo.seed ?? null,
    promptHash: contentHash(botPrompt()),
    datasetHash: contentHash(testSet),
    ...(runInfo.trainSha256 ? { trainingDataHash: runInfo.trainSha256 } : {}),
    models: await Promise.all(
      models.map(async (model) => ({
        ...model,
        digest: await ollamaDigest(OLLAMA_URL, model.name),
      })),
    ),
  });
}

interface EvalOptions {
  baseModel: string;
  tunedModel: string;
  minAccuracy: number;
  minAgreement: number;
  logMlflow: boolean;
}

/** Everything the tuned model has to be at least as good as. */
function scoreBaselines(
  baseModel: string,
  testSet: readonly LabeledText[],
): Promise<ContenderResult[]> {
  const fewShot = buildFewShotSystem(botPrompt(), readLabeledChat(PATHS.train));
  const contenders = [
    rulesContender(),
    ollamaContender(`${baseModel} zero-shot`, baseModel),
    ollamaContender(`${baseModel} few-shot`, baseModel, fewShot),
  ];
  return Promise.all(contenders.map((contender) => scoreContender(contender, testSet)));
}

function readOpenPoints(): string[] {
  const labels = readJson(
    PATHS.dataReport,
    z.object({ reviewedByHuman: z.number(), acceptedWithoutReview: z.number() }),
  );
  return openPoints(labels);
}

/** MLflow is optional: a missing server must not change the result of the gate. */
async function tryLogToMlflow(results: readonly ContenderResult[]): Promise<void> {
  try {
    await logToMlflow(results);
  } catch (error) {
    console.warn(`Not logged to MLflow: ${error instanceof Error ? error.message : error}`);
  }
}

function announceGate(gate: ReturnType<typeof decideGate>): void {
  if (gate.passed) {
    console.log("Gate passed: the tuned model is not worse than any baseline.");
    return;
  }
  console.error(`GATE FAILED:\n- ${gate.reasons.join("\n- ")}`);
  process.exitCode = 1;
}

async function evaluateModels(options: EvalOptions): Promise<void> {
  const { baseModel, tunedModel, minAccuracy, minAgreement } = options;
  const testSet = readTestSet();
  const baselines = await scoreBaselines(baseModel, testSet);
  const tuned = await scoreContender(ollamaContender(`${tunedModel} (LoRA)`, tunedModel), testSet);
  const pythonPredictions = readJson(PATHS.pythonPredictions, z.record(z.string(), z.string()));
  const agreementWithPython = agreement(pythonPredictions, tuned.predictions);
  const gate = decideGate({ tuned, baselines, minAccuracy, agreementWithPython, minAgreement });

  const results = [...baselines, tuned];
  console.log(formatTable(results));
  const notCovered = readOpenPoints();
  console.log(`Not covered:\n- ${notCovered.join("\n- ")}`);
  const provenance = await evalProvenance(testSet, [baseModel, tunedModel]);
  writeJson(PATHS.evalReport, { testSize: testSet.length, results, gate, notCovered, provenance });
  if (options.logMlflow) {
    await tryLogToMlflow(results);
  }
  announceGate(gate);
}

function parseCommandLine() {
  return parseArgs({
    allowPositionals: true,
    options: {
      model: { type: "string" },
      all: { type: "boolean", default: false },
      "accept-unreviewed": { type: "boolean", default: false },
      "validation-share": { type: "string", default: "0.15" },
      seed: { type: "string", default: "42" },
      "base-model": { type: "string", default: "smollm2:360m" },
      "tuned-model": { type: "string", default: "travelbot-intent" },
      "min-accuracy": { type: "string", default: "0.8" },
      "min-agreement": { type: "string", default: "0.9" },
      "log-mlflow": { type: "boolean", default: false },
    },
  });
}

type CliValues = ReturnType<typeof parseCommandLine>["values"];

const dataOptions = (values: CliValues) => ({
  acceptUnreviewed: values["accept-unreviewed"],
  validationShare: parseShare(values["validation-share"], "--validation-share"),
  seed: parseNumber(values.seed, "--seed"),
});

const evalOptions = (values: CliValues): EvalOptions => ({
  baseModel: values["base-model"],
  tunedModel: values["tuned-model"],
  minAccuracy: parseShare(values["min-accuracy"], "--min-accuracy"),
  minAgreement: parseShare(values["min-agreement"], "--min-agreement"),
  logMlflow: values["log-mlflow"],
});

async function main(): Promise<void> {
  const { positionals, values } = parseCommandLine();
  switch (positionals[0]) {
    case "label":
      return label({ model: values.model });
    case "review-import":
      return reviewImport({ all: values.all });
    case "review-export":
      return reviewExport();
    case "data":
      return buildData(dataOptions(values));
    case "eval":
      return evaluateModels(evalOptions(values));
    default:
      throw new Error("Commands: label, review-import, review-export, data, eval");
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
