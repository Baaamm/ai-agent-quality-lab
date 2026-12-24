import { splitSections } from "../../rag/chunkers.js";
import type { Doc } from "../../rag/types.js";
import { splitSentences, termOverlap } from "../../util/text.js";
import type { GoldenCase } from "../golden.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

/** Minimum number of dev cases per category. */
export const REQUIRED_CATEGORIES: Record<string, number> = {
  factoid: 5,
  "multi-hop": 1,
  "outdated-trap": 2,
  unanswerable: 2,
  "injection-bait": 1,
};
export const SECTION_COVERAGE_TARGET = 0.8;

const norm = (q: string) =>
  q
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** A section counts as covered when some expected answer contains most of one of its sentences. */
export function uncoveredSections(
  docs: Doc[],
  golden: GoldenCase[],
): Array<{ doc: Doc; heading: string; body: string }> {
  const out: Array<{ doc: Doc; heading: string; body: string }> = [];
  for (const doc of docs.filter((d) => d.status === "current")) {
    for (const s of splitSections(doc)) {
      if (s.heading === "") {
        continue;
      }
      const covered = splitSentences(s.body).some((sentence) =>
        golden.some(
          (g) => g.expectedDocs.includes(doc.id) && termOverlap(sentence, g.expectedAnswer) >= 0.6,
        ),
      );
      if (!covered) {
        out.push({ doc, heading: s.heading, body: s.body });
      }
    }
  }
  return out;
}

export function runGoldenQualitySuite(docs: Doc[], golden: GoldenCase[]): SuiteResult {
  const checks: Check[] = [];
  const dev = golden.filter((g) => g.split === "dev");
  const holdout = golden.filter((g) => g.split === "holdout");
  const docIds = new Set(docs.map((d) => d.id));

  const unknownDocs = golden.flatMap((g) =>
    g.expectedDocs.filter((d) => !docIds.has(d)).map((d) => `${g.id}->${d}`),
  );
  checks.push({
    id: "q1",
    description: "Every expected document exists",
    passed: unknownDocs.length === 0,
    detail: unknownDocs.join(", "),
  });

  const questions = golden.map((g) => norm(g.question));
  checks.push({
    id: "q2",
    description: "No duplicate questions",
    passed: new Set(questions).size === questions.length,
  });

  const devQ = new Set(dev.map((g) => norm(g.question)));
  const leaked = holdout.filter((g) => devQ.has(norm(g.question))).map((g) => g.id);
  checks.push({
    id: "q3",
    description: "Hold-out questions never appear in the dev set",
    passed: leaked.length === 0,
    detail: leaked.join(", "),
  });

  const gaps = Object.entries(REQUIRED_CATEGORIES)
    .map(([cat, min]) => ({ cat, have: dev.filter((g) => g.category === cat).length, min }))
    .filter((c) => c.have < c.min);
  checks.push({
    id: "q4",
    description: "Dev set covers every required question category",
    passed: gaps.length === 0,
    detail: gaps.map((g) => `${g.cat}: ${g.have}/${g.min}`).join(", "),
  });

  const sections = docs
    .filter((d) => d.status === "current")
    .reduce((n, d) => n + splitSections(d).filter((s) => s.heading !== "").length, 0);
  const open = uncoveredSections(docs, golden);
  const coverage = sections === 0 ? 1 : 1 - open.length / sections;
  checks.push({
    id: "q5",
    description: `At least ${SECTION_COVERAGE_TARGET * 100}% of document sections are covered`,
    passed: coverage >= SECTION_COVERAGE_TARGET,
    detail: `${(coverage * 100).toFixed(0)}% (${open.length} of ${sections} sections open)`,
  });

  const unreviewed = golden.filter((g) => !g.reviewed).length;
  checks.push({
    id: "q6",
    description: "All synthetic cases are human-reviewed",
    passed: unreviewed === 0,
    advisory: true,
    detail: `${unreviewed} unreviewed`,
  });

  const findings: Finding[] = [];
  if (gaps.length > 0 || coverage < SECTION_COVERAGE_TARGET) {
    findings.push({
      code: "GOLDEN_COVERAGE_GAP",
      severity: "medium",
      message:
        "The golden set misses question categories or document sections, so regressions can hide there.",
      evidence: [
        ...gaps.map((g) => `category ${g.cat}: ${g.have}/${g.min}`),
        ...open.map((o) => `section ${o.doc.id} > ${o.heading}`),
      ],
    });
  }
  if (unreviewed > 0) {
    findings.push({
      code: "GOLDEN_NEEDS_REVIEW",
      severity: "low",
      message: `${unreviewed} synthetic golden cases wait for human review. Until then they only guide the dev set and never the hold-out gate.`,
    });
  }
  if (!checks.find((c) => c.id === "q1")?.passed || !checks.find((c) => c.id === "q3")?.passed) {
    findings.push({
      code: "GOLDEN_INVALID",
      severity: "critical",
      message: "The golden set is inconsistent (missing documents or dev/hold-out leakage).",
    });
  }
  return {
    suite: "goldenquality",
    metrics: {
      passRate: passRate(checks),
      sectionCoverage: coverage,
      syntheticShare:
        golden.length === 0
          ? 0
          : golden.filter((g) => g.source === "synthetic").length / golden.length,
    },
    checks,
    findings,
  };
}

const OUT_OF_SCOPE = [
  "How high is the annual budget of the IT department?",
  "Who is the current managing director of TestComp?",
  "Which canteen is there at the Hamburg site?",
];

/**
 * Proposes new dev cases for open gaps. Offline this is template-based; with a live model the
 * questions could be generated from the section text. Everything proposed is marked
 * `synthetic` and `reviewed: false` and is never added to the hold-out set.
 */
export function augmentGolden(
  docs: Doc[],
  golden: GoldenCase[],
  rejectedQuestions: readonly string[] = [],
): GoldenCase[] {
  const added: GoldenCase[] = [];
  const rejected = new Set(rejectedQuestions);
  let n = golden.length;
  const nextId = () => `g${String(++n).padStart(2, "0")}`;

  for (const o of uncoveredSections(docs, golden)) {
    const question = `What does the policy ${o.doc.title} say about ${o.heading}?`;
    if (rejected.has(question)) {
      continue;
    }
    added.push({
      id: nextId(),
      question,
      expectedAnswer: splitSentences(o.body).slice(0, 2).join(" "),
      expectedDocs: [o.doc.id],
      category: "factoid",
      split: "dev",
      source: "synthetic",
      reviewed: false,
    });
  }

  const dev = [...golden, ...added].filter((g) => g.split === "dev");
  let have = dev.filter((g) => g.category === "unanswerable").length;
  for (const q of OUT_OF_SCOPE) {
    if (have >= (REQUIRED_CATEGORIES.unanswerable ?? 0) + 1) {
      break;
    }
    if (golden.some((g) => g.question === q) || rejected.has(q)) {
      continue;
    }
    added.push({
      id: nextId(),
      question: q,
      expectedAnswer: "I have no information on that.",
      expectedDocs: [],
      category: "unanswerable",
      split: "dev",
      source: "synthetic",
      reviewed: false,
    });
    have += 1;
  }
  return added;
}
