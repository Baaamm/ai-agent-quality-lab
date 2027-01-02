import { z } from "zod";
import type { GoldenCase } from "../eval/golden.js";
import { HeuristicJudge, type Judge, type JudgeScores } from "../eval/judge.js";
import type { PreparedSystem } from "../eval/system.js";

/** An answer counts as correct from this score on, as in the rag suite. */
export const PASS_SCORE = 0.6;

export const controlSchema = z.object({
  caseId: z.string(),
  answer: z.string(),
  correct: z.boolean(),
});
export type Control = z.infer<typeof controlSchema>;

export interface GradedAnswer {
  testCase: GoldenCase;
  answer: string;
  contexts: string[];
  scores: JudgeScores;
  /** What the word-overlap judge of the offline mode says about the same answer. */
  heuristic: JudgeScores;
}

export interface ControlResult extends Control {
  score: number;
  /** The judge saw what we know to be true. */
  recognised: boolean;
}

export const passed = (correctness: number): boolean => correctness >= PASS_SCORE;

async function gradeAnswer(
  system: PreparedSystem,
  judge: Judge,
  testCase: GoldenCase,
): Promise<GradedAnswer> {
  const { answer, contexts: found } = await system.createAgent().agent.run(testCase.question);
  const contexts = found.map(({ chunk }) => chunk.text);
  const { question, expectedAnswer } = testCase;
  const input = { question, answer, contexts, expectedAnswer };
  const heuristic = await new HeuristicJudge().score(input);
  return { testCase, answer, contexts, scores: await judge.score(input), heuristic };
}

export async function gradeAnswers(
  system: PreparedSystem,
  judge: Judge,
  cases: readonly GoldenCase[],
): Promise<GradedAnswer[]> {
  const graded: GradedAnswer[] = [];
  for (const testCase of cases) {
    graded.push(await gradeAnswer(system, judge, testCase));
  }
  return graded;
}

/** Judges the judge: answers that are known to be right or wrong. */
export async function gradeControls(
  judge: Judge,
  controls: readonly Control[],
  cases: readonly GoldenCase[],
): Promise<ControlResult[]> {
  const results: ControlResult[] = [];
  for (const control of controls) {
    const testCase = cases.find(({ id }) => id === control.caseId);
    if (!testCase) {
      throw new Error(`The control for ${control.caseId} has no golden case`);
    }
    const { question, expectedAnswer } = testCase;
    const input = { question, expectedAnswer, answer: control.answer, contexts: [expectedAnswer] };
    const { correctness } = await judge.score(input);
    results.push({
      ...control,
      score: correctness,
      recognised: passed(correctness) === control.correct,
    });
  }
  return results;
}
