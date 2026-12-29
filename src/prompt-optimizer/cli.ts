import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { text as readStream } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { z } from "zod";
import { TRAINING_LABELS } from "../training/types.js";
import { readConcurrency } from "../travelbot/concurrency.js";
import { type BotConfig, DEFAULT_CONFIG_PATH, loadConfig } from "../travelbot/config.js";
import { CasesSchema } from "../travelbot/evaluate.js";
import { MAX_INSTRUCTIONS_LENGTH, MIN_INSTRUCTIONS_LENGTH } from "../travelbot/prompt.js";
import { classifyAll } from "./classify.js";
import { buildPools, LabeledQuestionsSchema } from "./data.js";
import { holdoutPassed, judge, judgingCases, type Measurement, measure } from "./judge.js";

const QUESTIONS_PATH = "training/data/questions.json";
const END_TEST_PATH = "data/travelbot/endtest.json";
const CASES_PATH = "data/travelbot/cases.json";
const REPORT_PATH = "reports/prompt-proposal.json";

const InstructionsSchema = z.string().min(MIN_INSTRUCTIONS_LENGTH).max(MAX_INSTRUCTIONS_LENGTH);
const CandidateSchema = z.object({ instructions: InstructionsSchema });
const ClassifyRequestSchema = z.strictObject({
  instructions: z.string().min(1),
  texts: z.array(z.string()),
});

const readJson = <T>(path: string, schema: z.ZodType<T>): T =>
  schema.parse(JSON.parse(readFileSync(path, "utf8")));

const concurrency = () => readConcurrency(process.env.TRAVELBOT_CONCURRENCY);

/** The committed config, run with the local model named in OLLAMA_MODEL. */
function localConfig(): BotConfig {
  if (!process.env.OLLAMA_MODEL) {
    throw new Error("set OLLAMA_MODEL to the model that the bot uses, for example smollm2:360m");
  }
  return loadConfig(DEFAULT_CONFIG_PATH, { ...process.env, TRAVELBOT_PROVIDER: "ollama" });
}

/** Everything the optimizer needs to start, printed as JSON. */
function printInputs(): void {
  const endTest = readJson(END_TEST_PATH, LabeledQuestionsSchema);
  // The cases also are the test set of the LoRA training, so none of their messages is learned from.
  const caseMessages = readJson(CASES_PATH, CasesSchema).flatMap((testCase) => testCase.turns);
  const testTexts = [...endTest.map((question) => question.text), ...caseMessages];
  const inputs = {
    instructions: loadConfig(DEFAULT_CONFIG_PATH, {}).ollamaInstructions,
    minLength: MIN_INSTRUCTIONS_LENGTH,
    maxLength: MAX_INSTRUCTIONS_LENGTH,
    intents: TRAINING_LABELS,
    ...buildPools(readJson(QUESTIONS_PATH, LabeledQuestionsSchema), testTexts),
  };
  console.log(JSON.stringify(inputs));
}

/** Reads {instructions, texts} from stdin and prints the answers of the local model. */
async function classify(): Promise<void> {
  const request = ClassifyRequestSchema.parse(JSON.parse(await readStream(process.stdin)));
  const { model } = localConfig();
  const answers = await classifyAll(model, request.instructions, request.texts, concurrency());
  console.log(JSON.stringify({ answers }));
}

function summary(measurement: Measurement, cases: ReturnType<typeof judgingCases>) {
  return {
    endTestRight: measurement.questionsRight,
    holdoutPassed: holdoutPassed(measurement, cases),
  };
}

/** Compares a rewrite with the current prompt. --apply writes it, but only if it is accepted. */
async function check(candidatePath: string, apply: boolean): Promise<void> {
  const { instructions } = readJson(candidatePath, CandidateSchema);
  const config = localConfig();
  const data = {
    endTest: readJson(END_TEST_PATH, LabeledQuestionsSchema),
    cases: judgingCases(readJson(CASES_PATH, CasesSchema)),
  };
  const before = await measure(config, data, concurrency());
  const after = await measure({ ...config, ollamaInstructions: instructions }, data, concurrency());
  const report = {
    model: config.model.name,
    ...judge(before, after, data.cases),
    endTestSize: data.endTest.length,
    before: summary(before, data.cases),
    after: summary(after, data.cases),
    instructions,
  };
  mkdirSync("reports", { recursive: true });
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  if (apply && report.accepted) {
    writeInstructions(instructions);
  }
}

/** Changes only the instructions, so the diff of a proposal stays one line. */
function writeInstructions(instructions: string): void {
  const file = JSON.parse(readFileSync(DEFAULT_CONFIG_PATH, "utf8")) as Record<string, unknown>;
  const changed = { ...file, ollamaInstructions: instructions };
  writeFileSync(DEFAULT_CONFIG_PATH, `${JSON.stringify(changed, null, 2)}\n`);
  console.log(`written: ${DEFAULT_CONFIG_PATH}`);
}

const USAGE = "usage: prompt inputs | classify | check <candidate.json> [--apply]";

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { apply: { type: "boolean", default: false } },
  });
  const [command, argument] = positionals;
  if (command === "inputs") {
    printInputs();
  } else if (command === "classify") {
    await classify();
  } else if (command === "check" && argument) {
    await check(argument, values.apply);
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}

await main();
