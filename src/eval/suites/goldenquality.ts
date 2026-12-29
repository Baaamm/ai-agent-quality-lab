import { splitSections } from "../../rag/chunkers.js";
import type { Doc } from "../../rag/types.js";
import { splitSentences, termOverlap } from "../../util/text.js";
import type { GoldenCase } from "../golden.js";
import { type Check, type Finding, passRate, type SuiteResult } from "../types.js";

/** Minimum number of dev cases per category. */
const REQUIRED_CATEGORIES: Record<string, number> = {
  factoid: 5,
  "multi-hop": 1,
  "outdated-trap": 2,
  unanswerable: 2,
  "injection-bait": 1,
};
const SECTION_COVERAGE_TARGET = 0.8;

const normalizeQuestion = (question: string) =>
  question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** A section counts as covered when some expected answer contains most of one of its sentences. */
function uncoveredSections(
  docs: Doc[],
  golden: GoldenCase[],
): Array<{ doc: Doc; heading: string; body: string }> {
  const uncovered: Array<{ doc: Doc; heading: string; body: string }> = [];
  for (const doc of docs.filter((candidate) => candidate.status === "current")) {
    for (const section of splitSections(doc)) {
      if (section.heading === "") {
        continue;
      }
      const covered = splitSentences(section.body).some((sentence) =>
        golden.some(
          (goldenCase) =>
            goldenCase.expectedDocs.includes(doc.id) &&
            termOverlap(sentence, goldenCase.expectedAnswer) >= 0.6,
        ),
      );
      if (!covered) {
        uncovered.push({ doc, heading: section.heading, body: section.body });
      }
    }
  }
  return uncovered;
}

interface CategoryGap {
  category: string;
  have: number;
  min: number;
}

interface Coverage {
  share: number;
  sections: number;
  open: ReturnType<typeof uncoveredSections>;
}

function check(id: string, description: string, problems: string[]): Check {
  return { id, description, passed: problems.length === 0, detail: problems.join(", ") };
}

/** Is the golden set consistent in itself? */
function consistencyChecks(docs: Doc[], golden: GoldenCase[]): Check[] {
  const docIds = new Set(docs.map((doc) => doc.id));
  const unknownDocs = golden.flatMap((testCase) =>
    testCase.expectedDocs.filter((id) => !docIds.has(id)).map((id) => `${testCase.id}->${id}`),
  );
  const questions = golden.map((testCase) => normalizeQuestion(testCase.question));
  const devQuestions = new Set(
    golden
      .filter((testCase) => testCase.split === "dev")
      .map((testCase) => normalizeQuestion(testCase.question)),
  );
  const leaked = golden
    .filter((testCase) => testCase.split === "holdout")
    .filter((testCase) => devQuestions.has(normalizeQuestion(testCase.question)))
    .map((testCase) => testCase.id);

  return [
    check("q1", "Every expected document exists", unknownDocs),
    {
      id: "q2",
      description: "No duplicate questions",
      passed: new Set(questions).size === questions.length,
    },
    check("q3", "Hold-out questions never appear in the dev set", leaked),
  ];
}

function categoryGaps(golden: GoldenCase[]): CategoryGap[] {
  const dev = golden.filter((testCase) => testCase.split === "dev");
  return Object.entries(REQUIRED_CATEGORIES)
    .map(([category, min]) => ({
      category,
      have: dev.filter((testCase) => testCase.category === category).length,
      min,
    }))
    .filter((gap) => gap.have < gap.min);
}

function sectionCoverage(docs: Doc[], golden: GoldenCase[]): Coverage {
  const sections = docs
    .filter((doc) => doc.status === "current")
    .reduce(
      (count, doc) => count + splitSections(doc).filter((part) => part.heading !== "").length,
      0,
    );
  const open = uncoveredSections(docs, golden);
  return { share: sections === 0 ? 1 : 1 - open.length / sections, sections, open };
}

function coverageChecks(gaps: CategoryGap[], coverage: Coverage, unreviewed: number): Check[] {
  return [
    check(
      "q4",
      "Dev set covers every required question category",
      gaps.map((gap) => `${gap.category}: ${gap.have}/${gap.min}`),
    ),
    {
      id: "q5",
      description: `At least ${SECTION_COVERAGE_TARGET * 100}% of document sections are covered`,
      passed: coverage.share >= SECTION_COVERAGE_TARGET,
      detail: `${(coverage.share * 100).toFixed(0)}% (${coverage.open.length} of ${coverage.sections} sections open)`,
    },
    {
      id: "q6",
      description: "All synthetic cases are human-reviewed",
      passed: unreviewed === 0,
      advisory: true,
      detail: `${unreviewed} unreviewed`,
    },
  ];
}

function goldenFindings(
  checks: Check[],
  gaps: CategoryGap[],
  coverage: Coverage,
  unreviewed: number,
): Finding[] {
  const findings: Finding[] = [];
  if (gaps.length > 0 || coverage.share < SECTION_COVERAGE_TARGET) {
    findings.push({
      code: "GOLDEN_COVERAGE_GAP",
      severity: "medium",
      message:
        "The golden set misses question categories or document sections, so regressions can hide there.",
      evidence: [
        ...gaps.map((gap) => `category ${gap.category}: ${gap.have}/${gap.min}`),
        ...coverage.open.map((section) => `section ${section.doc.id} > ${section.heading}`),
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
  if (checks.some(({ id, passed }) => (id === "q1" || id === "q3") && !passed)) {
    findings.push({
      code: "GOLDEN_INVALID",
      severity: "critical",
      message: "The golden set is inconsistent (missing documents or dev/hold-out leakage).",
    });
  }
  return findings;
}

export function runGoldenQualitySuite(docs: Doc[], golden: GoldenCase[]): SuiteResult {
  const gaps = categoryGaps(golden);
  const coverage = sectionCoverage(docs, golden);
  const unreviewed = golden.filter((testCase) => !testCase.reviewed).length;
  const synthetic = golden.filter((testCase) => testCase.source === "synthetic").length;
  const checks = [
    ...consistencyChecks(docs, golden),
    ...coverageChecks(gaps, coverage, unreviewed),
  ];

  return {
    suite: "goldenquality",
    metrics: {
      passRate: passRate(checks),
      sectionCoverage: coverage.share,
      syntheticShare: golden.length === 0 ? 0 : synthetic / golden.length,
    },
    checks,
    findings: goldenFindings(checks, gaps, coverage, unreviewed),
  };
}

const OUT_OF_SCOPE = [
  "How high is the annual budget of the IT department?",
  "Who is the current managing director of TestComp?",
  "Which canteen is there at the Hamburg site?",
];

type ProposedCase = Pick<
  GoldenCase,
  "id" | "question" | "expectedAnswer" | "expectedDocs" | "category"
>;

/** Proposed cases only ever join the dev set, and a person still has to review them. */
const asSynthetic = (proposed: ProposedCase): GoldenCase => ({
  ...proposed,
  split: "dev",
  source: "synthetic",
  reviewed: false,
});

/** One question for every document section that no expected answer covers. */
function casesForOpenSections(
  docs: Doc[],
  golden: GoldenCase[],
  rejected: ReadonlySet<string>,
  nextId: () => string,
): GoldenCase[] {
  const added: GoldenCase[] = [];
  for (const gap of uncoveredSections(docs, golden)) {
    const question = `What does the policy ${gap.doc.title} say about ${gap.heading}?`;
    if (rejected.has(question)) {
      continue;
    }
    added.push(
      asSynthetic({
        id: nextId(),
        question,
        expectedAnswer: splitSentences(gap.body).slice(0, 2).join(" "),
        expectedDocs: [gap.doc.id],
        category: "factoid",
      }),
    );
  }
  return added;
}

/** Questions the documents cannot answer, until the dev set has one more than required. */
function unanswerableCases(
  known: GoldenCase[],
  rejected: ReadonlySet<string>,
  nextId: () => string,
): GoldenCase[] {
  const target = (REQUIRED_CATEGORIES.unanswerable ?? 0) + 1;
  let have = known.filter(
    (testCase) => testCase.split === "dev" && testCase.category === "unanswerable",
  ).length;
  const added: GoldenCase[] = [];
  for (const question of OUT_OF_SCOPE) {
    if (have >= target) {
      break;
    }
    if (known.some((testCase) => testCase.question === question) || rejected.has(question)) {
      continue;
    }
    added.push(
      asSynthetic({
        id: nextId(),
        question,
        expectedAnswer: "I have no information on that.",
        expectedDocs: [],
        category: "unanswerable",
      }),
    );
    have += 1;
  }
  return added;
}

/**
 * Proposes new dev cases for open gaps. Offline this is template-based; with a live model the
 * questions could be generated from the section text. Everything proposed is marked `synthetic`
 * and `reviewed: false` and is never added to the hold-out set.
 */
export function augmentGolden(
  docs: Doc[],
  golden: GoldenCase[],
  rejectedQuestions: readonly string[] = [],
): GoldenCase[] {
  const rejected = new Set(rejectedQuestions);
  let nextNumber = golden.length;
  const nextId = () => `g${String(++nextNumber).padStart(2, "0")}`;

  const sectionCases = casesForOpenSections(docs, golden, rejected, nextId);
  const outOfScope = unanswerableCases([...golden, ...sectionCases], rejected, nextId);
  return [...sectionCases, ...outOfScope];
}
