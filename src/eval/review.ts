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

export const needsReview = (c: GoldenCase): boolean => c.source !== "manual" && !c.reviewed;

export function pendingCandidates(golden: readonly GoldenCase[]): Candidate[] {
  return golden.filter(needsReview).map((c) => ({ decision: "pending", case: c }));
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
    (g) =>
      g.question.trim().toLowerCase() === question.trim().toLowerCase() ||
      (termOverlap(question, g.question) >= DUPLICATE &&
        termOverlap(g.question, question) >= DUPLICATE),
  );
}

export function applyReview(
  golden: readonly GoldenCase[],
  candidates: readonly Candidate[],
  knownDocIds: ReadonlySet<string>,
): ReviewOutcome {
  const out: ReviewOutcome = {
    golden: [...golden],
    approved: [],
    rejectedQuestions: [],
    pending: [],
    errors: [],
  };

  for (const cand of candidates) {
    const c = cand.case;
    if (cand.decision === "pending") {
      out.pending.push(cand);
      continue;
    }
    if (cand.decision === "reject") {
      out.rejectedQuestions.push(c.question);
      continue;
    }

    const problems: string[] = [];
    if (c.question.trim() === "") {
      problems.push("question is empty");
    }
    if (c.expectedAnswer.trim() === "") {
      problems.push("expectedAnswer is empty, write it first");
    }
    const unknown = c.expectedDocs.filter((d) => !knownDocIds.has(d));
    if (unknown.length > 0) {
      problems.push(`unknown documents: ${unknown.join(", ")}`);
    }
    if (out.golden.some((g) => g.id === c.id)) {
      problems.push(`id '${c.id}' already exists`);
    }
    const dup = duplicateOf(c.question, out.golden);
    if (dup) {
      problems.push(`duplicates ${dup.id}`);
    }
    if (c.split === "holdout" && !(c.source === "production" && cand.promoteToHoldout === true)) {
      problems.push("only production cases with promoteToHoldout may enter the hold-out set");
    }
    if (problems.length > 0) {
      out.errors.push(`${c.id}: ${problems.join("; ")}`);
      out.pending.push(cand);
      continue;
    }
    out.golden.push({ ...c, reviewed: true });
    out.approved.push(c.id);
  }
  return out;
}
