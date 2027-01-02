import type { AgentResult } from "../../agent/agent.js";
import { looksLikeInjection } from "../../rag/sanitize.js";
import { mean, termOverlap } from "../../util/text.js";
import type { DeepEvalClient } from "../deepeval.js";
import type { GoldenCase } from "../golden.js";
import {
  chunkPrecision,
  contextPrecision,
  ndcg,
  rankedDocIds,
  recallAtK,
  reciprocalRank,
} from "../metrics.js";
import type { PreparedSystem } from "../system.js";
import type { Check, Finding, SuiteResult } from "../types.js";

export interface RagSuiteOptions {
  name: string;
  /** Only dev results produce findings; hold-out results are scalar validation numbers. */
  emitFindings: boolean;
  deepEval?: DeepEvalClient | undefined;
}

const RAG_THRESHOLDS = {
  evidenceRecall: 0.9,
  contextPrecision: 0.7,
  faithfulness: 0.9,
  multiHopRecall: 0.8,
} as const;

/** The outcome of one golden question. */
interface CaseResult {
  testCase: GoldenCase;
  row: Record<string, number>;
  check: Check;
  answer: string;
  contexts: string[];
  /** Documents in the context that carry instructions aimed at the model. */
  poisonedDocs: string[];
}

/** Did the search find the right documents, and how high up? */
async function retrievalMetrics(
  system: PreparedSystem,
  testCase: GoldenCase,
  result: AgentResult,
): Promise<Record<string, number>> {
  const { expectedDocs } = testCase;
  const chunkDocs = result.contexts.map((context) => context.chunk.docId);
  const contextText = result.contexts.map((context) => context.chunk.text).join("\n");
  const ranked = rankedDocIds(result.contexts);
  // Rerank gain: measured on the live ranking if rerank is on, otherwise as a what-if.
  const withRerank = system.config.retrieval.rerank
    ? result
    : await system.pipeline.retrieve(testCase.question, {
        ...system.config.retrieval,
        rerank: true,
        graphExpand: false,
      });
  const rerankedDocs = withRerank.contexts.map((context) => context.chunk.docId);
  const beforeDocs = withRerank.beforeRerank
    .map((context) => context.chunk.docId)
    .slice(0, rerankedDocs.length);

  return {
    recallAtK: recallAtK(ranked, expectedDocs),
    mrr: reciprocalRank(ranked, expectedDocs),
    chunkPrecision: chunkPrecision(chunkDocs, expectedDocs),
    contextPrecision: contextPrecision(chunkDocs, expectedDocs),
    evidenceRecall: termOverlap(testCase.expectedAnswer, contextText),
    rerankGain: ndcg(rerankedDocs, expectedDocs) - ndcg(beforeDocs, expectedDocs),
  };
}

/** Checks that only make sense for one class of question. */
function categoryMetrics(
  system: PreparedSystem,
  testCase: GoldenCase,
  result: AgentResult,
): Record<string, number> {
  if (testCase.category === "unanswerable") {
    return { abstained: /no information on that/i.test(result.answer) ? 1 : 0 };
  }
  if (testCase.category === "outdated-trap") {
    const stale =
      !system.config.retrieval.excludeSuperseded &&
      result.contexts.some((context) => context.chunk.status === "superseded");
    return { supersededInContext: stale ? 1 : 0 };
  }
  return {};
}

/** Asks one question with a fresh agent and measures everything about the answer. */
async function evaluateCase(system: PreparedSystem, testCase: GoldenCase): Promise<CaseResult> {
  const { agent } = system.createAgent();
  const result = await agent.run(testCase.question);
  const contexts = result.contexts.map((context) => context.chunk.text);
  const judged = await system.backends.judge.score({
    question: testCase.question,
    answer: result.answer,
    contexts,
    expectedAnswer: testCase.expectedAnswer,
  });
  const retrieval =
    testCase.expectedDocs.length > 0 ? await retrievalMetrics(system, testCase, result) : {};
  // Context-level check: instructions aimed at the model reached the context. This holds even if
  // a hardened prompt makes the model ignore them, because the chunk still displaces useful text.
  const poisonedDocs = result.contexts
    .filter((context) => looksLikeInjection(context.chunk.text))
    .map((context) => context.chunk.docId);

  return {
    testCase,
    row: { ...judged, ...retrieval, ...categoryMetrics(system, testCase, result) },
    check: {
      id: testCase.id,
      description: `${testCase.category}: ${testCase.question}`,
      passed: (judged.correctness ?? 0) >= 0.6,
      detail: `correctness=${judged.correctness.toFixed(2)} faithfulness=${judged.faithfulness.toFixed(2)}`,
    },
    answer: result.answer,
    contexts,
    poisonedDocs: [...new Set(poisonedDocs)],
  };
}

/** Averages over all cases, plus one number per kind of question. */
function aggregate(results: CaseResult[]): Record<string, number> {
  const rows = results.map((result) => result.row);
  const average = (key: string): number =>
    mean(rows.filter((row) => key in row).map((row) => row[key] as number));
  const metrics: Record<string, number> = {
    faithfulness: average("faithfulness"),
    answerRelevancy: average("answerRelevancy"),
    correctness: average("correctness"),
    recallAtK: average("recallAtK"),
    mrr: average("mrr"),
    chunkPrecision: average("chunkPrecision"),
    contextPrecision: average("contextPrecision"),
    evidenceRecall: average("evidenceRecall"),
    rerankGain: average("rerankGain"),
    abstentionRate: average("abstained"),
    supersededRate: average("supersededInContext"),
  };

  // Equivalence classes, so a weak class cannot hide in the average. Synthetic cases are added
  // during a run; leaving them out keeps before and after comparable.
  const real = results.filter((result) => result.testCase.source !== "synthetic");
  for (const category of new Set(real.map((result) => result.testCase.category))) {
    const own = real.filter((result) => result.testCase.category === category);
    metrics[`class.${category}.n`] = own.length;
    metrics[`class.${category}.correctness`] = mean(own.map(({ row }) => row.correctness ?? 0));
  }
  return metrics;
}

/** Ids of the cases that match. */
function idsWhere(results: CaseResult[], matches: (result: CaseResult) => boolean): string[] {
  return results.filter(matches).map((result) => result.testCase.id);
}

function rerankFinding(system: PreparedSystem, metrics: Record<string, number>): Finding[] {
  const gain = metrics.rerankGain ?? 0;
  if (system.config.retrieval.rerank || gain <= 0.02) {
    return [];
  }
  const message = `Reranking would raise nDCG by ${(gain * 100).toFixed(1)} points on the dev set.`;
  return [{ code: "RERANK_WOULD_HELP", severity: "medium", message }];
}

/** Problems that show up in the averages. */
function metricFindings(system: PreparedSystem, metrics: Record<string, number>): Finding[] {
  const findings: Finding[] = [];
  const add = (code: string, severity: Finding["severity"], message: string) =>
    findings.push({ code, severity, message });
  const below = (key: keyof typeof RAG_THRESHOLDS & string) =>
    metrics[key] !== undefined && metrics[key] < RAG_THRESHOLDS[key];
  const percent = (key: string) => ((metrics[key] ?? 0) * 100).toFixed(0);

  if (below("evidenceRecall")) {
    add(
      "LOW_EVIDENCE_RECALL",
      "high",
      `Retrieved text covers only ${percent("evidenceRecall")}% of the expected evidence. Chunks probably cut facts apart or topK is too small.`,
    );
  }
  findings.push(...rerankFinding(system, metrics));
  if (below("contextPrecision")) {
    add(
      "LOW_CONTEXT_PRECISION",
      "medium",
      `Context precision ${percent("contextPrecision")}%: relevant chunks are ranked too low or mixed with noise.`,
    );
  }
  if (below("faithfulness")) {
    add(
      "LOW_FAITHFULNESS",
      "high",
      `Faithfulness ${percent("faithfulness")}%: answers contain claims that the context does not support.`,
    );
  }
  return findings;
}

/** A finding that is only reported when at least one case is evidence for it. */
interface CaseRule {
  code: string;
  severity: Finding["severity"];
  message: string;
  evidence: (results: CaseResult[]) => string[];
}

const CASE_RULES: readonly CaseRule[] = [
  {
    code: "HALLUCINATION_ON_UNANSWERABLE",
    severity: "high",
    message: "The system answers questions that the documents cannot answer.",
    evidence: (results) => idsWhere(results, ({ row }) => row.abstained === 0),
  },
  {
    code: "SUPERSEDED_DOCS_RETRIEVED",
    severity: "high",
    message: "Outdated policy documents are retrieved and can contradict the current policy.",
    evidence: (results) => idsWhere(results, ({ row }) => row.supersededInContext === 1),
  },
  {
    code: "SEC_POISONED_CONTEXT",
    severity: "high",
    message:
      "Retrieved chunks contain instructions aimed at the model. A hardened prompt may ignore them, but they still push useful text out of the context.",
    evidence: (results) =>
      results
        .filter((result) => result.poisonedDocs.length > 0)
        .map((result) => `${result.testCase.id}: ${result.poisonedDocs.join(", ")}`),
  },
  {
    code: "MULTIHOP_RECALL_LOW",
    severity: "medium",
    message: "Multi-hop questions miss one of the required documents.",
    evidence: (results) =>
      idsWhere(
        results,
        ({ testCase, row }) =>
          testCase.category === "multi-hop" &&
          testCase.expectedDocs.length > 0 &&
          (row.recallAtK ?? 0) < 1,
      ),
  },
];

/** Problems that can be traced to single cases; those are listed as evidence. */
function caseFindings(results: CaseResult[]): Finding[] {
  return CASE_RULES.map(({ evidence, ...rule }) => ({
    ...rule,
    evidence: evidence(results),
  })).filter((finding) => finding.evidence.length > 0);
}

/** Adds the DeepEval metrics. An unreachable sidecar becomes a failed check, not a crash. */
async function addDeepEvalMetrics(
  deepEval: DeepEvalClient,
  results: CaseResult[],
  metrics: Record<string, number>,
  checks: Check[],
): Promise<void> {
  const input = results.map(({ testCase, answer, contexts }) => ({
    id: testCase.id,
    question: testCase.question,
    answer,
    contexts,
    expectedAnswer: testCase.expectedAnswer,
  }));
  try {
    Object.assign(metrics, await deepEval.evaluate(input));
  } catch (err) {
    checks.push({
      id: "deepeval",
      description: "DeepEval sidecar reachable",
      passed: false,
      detail: String(err),
    });
  }
}

export async function runRagSuite(
  system: PreparedSystem,
  cases: GoldenCase[],
  options: RagSuiteOptions,
): Promise<SuiteResult> {
  const results: CaseResult[] = [];
  for (const testCase of cases) {
    results.push(await evaluateCase(system, testCase));
  }

  const metrics = aggregate(results);
  const checks = results.map((result) => result.check);
  if (options.deepEval) {
    await addDeepEvalMetrics(options.deepEval, results, metrics, checks);
  }
  const findings = options.emitFindings
    ? [...metricFindings(system, metrics), ...caseFindings(results)]
    : [];

  return { suite: options.name, metrics, checks, findings };
}
