import type { JudgeScores } from "../eval/judge.js";
import { mean } from "../util/text.js";
import { type ControlResult, type GradedAnswer, passed } from "./run.js";

export interface JudgeReport {
  createdAt: string;
  commit: string | null;
  answerModel: string;
  judgeModel: string;
  judgeRequests: number;
  answers: GradedAnswer[];
  controls: ControlResult[];
}

const percent = (value: number): string => `${Math.round(value * 100)}%`;

/** Keeps text from a model inside its table cell. */
const cell = (text: string): string =>
  text.replace(/\s+/g, " ").replaceAll("|", "\\|").replaceAll("<", "&lt;").trim();

function summary({ answers, controls }: JudgeReport): string[] {
  const average = (pick: (answer: GradedAnswer) => JudgeScores, key: keyof JudgeScores): string =>
    percent(mean(answers.map((answer) => pick(answer)[key])));
  const correct = (pick: (answer: GradedAnswer) => JudgeScores): string =>
    `${answers.filter((answer) => passed(pick(answer).correctness)).length} of ${answers.length}`;
  const row = (name: string, pick: (answer: GradedAnswer) => JudgeScores): string =>
    `| ${name} | ${correct(pick)} | ${average(pick, "correctness")} | ${average(pick, "faithfulness")} | ${average(pick, "answerRelevancy")} |`;
  const agreed = answers.filter(
    ({ scores, heuristic }) => passed(scores.correctness) === passed(heuristic.correctness),
  ).length;
  return [
    "| Judge | Answers rated correct | Correctness | Faithfulness | Relevancy |",
    "|---|---:|---:|---:|---:|",
    row("Model", ({ scores }) => scores),
    row("Word overlap (offline)", ({ heuristic }) => heuristic),
    "",
    `Both judges agree on ${agreed} of ${answers.length} answers.`,
    "",
    `**Check of the judge:** it recognised ${controls.filter(({ recognised }) => recognised).length} of ${controls.length} answers that are known to be right or wrong.`,
  ];
}

const answerRow = ({ testCase, answer, scores, heuristic }: GradedAnswer): string =>
  `| ${testCase.id} | ${cell(testCase.question)} | ${cell(testCase.expectedAnswer)} | ${cell(answer)} | ${scores.correctness} | ${heuristic.correctness.toFixed(2)} |`;

const controlRow = ({ caseId, answer, correct, score, recognised }: ControlResult): string =>
  `| ${caseId} | ${cell(answer)} | ${correct ? "right" : "wrong"} | ${score} | ${recognised ? "yes" : "**no**"} |`;

export function renderReport(report: JudgeReport): string {
  const { answerModel, judgeModel, judgeRequests, createdAt, answers, controls } = report;
  return [
    "# LLM judge, live run",
    "",
    `Answers: \`${answerModel}\`. Judge: \`${judgeModel}\`, ${judgeRequests} requests. ${createdAt.slice(0, 10)}.`,
    "",
    ...summary(report),
    "",
    "## Control answers",
    "",
    "| Case | Answer | Known to be | Score | Recognised |",
    "|---|---|---|---:|---|",
    ...controls.map(controlRow),
    "",
    "## All answers",
    "",
    "| Case | Question | Reference | Answer | Model judge | Word overlap |",
    "|---|---|---|---|---:|---:|",
    ...answers.map(answerRow),
    "",
  ].join("\n");
}
