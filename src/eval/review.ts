import { z } from "zod";
import { termOverlap } from "../util/text.js";
import { type GoldenCase, goldenCaseSchema } from "./golden.js";

/**
 * Human review of golden cases that machines proposed (synthetic augmentation, production traces).
 * Nothing a machine proposes enters the golden set until a person approved it here.
 */

export const candidateSchema = z.object({
  decision: z.enum(["pending", "approve", "reject"]),
  /** Free text for the reviewer, e.g. "PII masked, please check". */
  note: z.string().optional(),
  /** Production cases only: use the case in the hold-out split. */
  promoteToHoldout: z.boolean().optional(),
  case: goldenCaseSchema,
});
export type Candidate = z.infer<typeof candidateSchema>;

export const candidateFileSchema = z.array(candidateSchema);

export const needsReview = (testCase: GoldenCase): boolean =>
  testCase.source !== "manual" && !testCase.reviewed;

export function pendingCandidates(golden: readonly GoldenCase[]): Candidate[] {
  return golden.filter(needsReview).map((testCase) => ({ decision: "pending", case: testCase }));
}

export interface ReviewOutcome {
  golden: GoldenCase[];
  approved: string[];
  /** Questions of rejected cases. They are not proposed again. */
  rejectedQuestions: string[];
  pending: Candidate[];
  /** Entries that could not be applied, with the reason. Everything else was applied. */
  errors: string[];
}

const DUPLICATE = 0.95;

function duplicateOf(question: string, existing: readonly GoldenCase[]): GoldenCase | undefined {
  return existing.find(
    (existing) =>
      existing.question.trim().toLowerCase() === question.trim().toLowerCase() ||
      (termOverlap(question, existing.question) >= DUPLICATE &&
        termOverlap(existing.question, question) >= DUPLICATE),
  );
}

/** Why an approved candidate still cannot enter the golden set. Empty means it can. */
function approvalProblems(
  candidate: Candidate,
  golden: readonly GoldenCase[],
  knownDocIds: ReadonlySet<string>,
): string[] {
  const testCase = candidate.case;
  const problems: string[] = [];
  if (testCase.question.trim() === "") {
    problems.push("question is empty");
  }
  if (testCase.expectedAnswer.trim() === "") {
    problems.push("expectedAnswer is empty, write it first");
  }
  const unknown = testCase.expectedDocs.filter((id) => !knownDocIds.has(id));
  if (unknown.length > 0) {
    problems.push(`unknown documents: ${unknown.join(", ")}`);
  }
  if (golden.some((existing) => existing.id === testCase.id)) {
    problems.push(`id '${testCase.id}' already exists`);
  }
  const duplicate = duplicateOf(testCase.question, golden);
  if (duplicate) {
    problems.push(`duplicates ${duplicate.id}`);
  }
  const promoted = testCase.source === "production" && candidate.promoteToHoldout === true;
  if (testCase.split === "holdout" && !promoted) {
    problems.push("only production cases with promoteToHoldout may enter the hold-out set");
  }
  return problems;
}

export function applyReview(
  golden: readonly GoldenCase[],
  candidates: readonly Candidate[],
  knownDocIds: ReadonlySet<string>,
): ReviewOutcome {
  const outcome: ReviewOutcome = {
    golden: [...golden],
    approved: [],
    rejectedQuestions: [],
    pending: [],
    errors: [],
  };

  for (const candidate of candidates) {
    const testCase = candidate.case;
    if (candidate.decision === "pending") {
      outcome.pending.push(candidate);
      continue;
    }
    if (candidate.decision === "reject") {
      outcome.rejectedQuestions.push(testCase.question);
      continue;
    }
    const problems = approvalProblems(candidate, outcome.golden, knownDocIds);
    if (problems.length > 0) {
      outcome.errors.push(`${testCase.id}: ${problems.join("; ")}`);
      outcome.pending.push(candidate);
      continue;
    }
    outcome.golden.push({ ...testCase, reviewed: true });
    outcome.approved.push(testCase.id);
  }
  return outcome;
}
