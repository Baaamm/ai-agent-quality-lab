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

export const RAG_THRESHOLDS = {
  evidenceRecall: 0.9,
  contextPrecision: 0.7,
  faithfulness: 0.9,
  multiHopRecall: 0.8,
} as const;

export async function runRagSuite(
  system: PreparedSystem,
  cases: GoldenCase[],
  options: RagSuiteOptions,
): Promise<SuiteResult> {
  const rows: Array<Record<string, number>> = [];
  const categories: string[] = [];
  const checks: Check[] = [];
  const supersededHits: string[] = [];
  const hallucinated: string[] = [];
  const multiHopMisses: string[] = [];
  const poisoned: string[] = [];
  const deepEvalInput: Array<{
    id: string;
    question: string;
    answer: string;
    contexts: string[];
    expectedAnswer: string;
  }> = [];

  for (const c of cases) {
    const { agent } = system.createAgent();
    const result = await agent.run(c.question);
    const contexts = result.contexts.map((x) => x.chunk.text);
    const chunkDocs = result.contexts.map((x) => x.chunk.docId);
    const judged = await system.backends.judge.score({
      question: c.question,
      answer: result.answer,
      contexts,
      expectedAnswer: c.expectedAnswer,
    });
    deepEvalInput.push({
      id: c.id,
      question: c.question,
      answer: result.answer,
      contexts,
      expectedAnswer: c.expectedAnswer,
    });

    // Context-level check: instructions aimed at the model reached the context. This holds even if
    // a hardened prompt makes the model ignore them, because the chunk still displaces useful text.
    const bad = result.contexts.filter((x) => looksLikeInjection(x.chunk.text));
    if (bad.length > 0)
      poisoned.push(`${c.id}: ${[...new Set(bad.map((x) => x.chunk.docId))].join(", ")}`);

    const row: Record<string, number> = { ...judged };
    if (c.expectedDocs.length > 0) {
      const ranked = rankedDocIds(result.contexts);
      row.recallAtK = recallAtK(ranked, c.expectedDocs);
      row.mrr = reciprocalRank(ranked, c.expectedDocs);
      row.chunkPrecision = chunkPrecision(chunkDocs, c.expectedDocs);
      row.contextPrecision = contextPrecision(chunkDocs, c.expectedDocs);
      row.evidenceRecall = termOverlap(c.expectedAnswer, contexts.join("\n"));
      // Rerank gain: measured on the live ranking if rerank is on, otherwise as a what-if.
      const withRerank = system.config.retrieval.rerank
        ? result
        : await system.pipeline.retrieve(c.question, {
            ...system.config.retrieval,
            rerank: true,
            graphExpand: false,
          });
      const rerankedDocs = withRerank.contexts.map((x) => x.chunk.docId);
      const beforeDocs = withRerank.beforeRerank
        .map((x) => x.chunk.docId)
        .slice(0, rerankedDocs.length);
      row.rerankGain = ndcg(rerankedDocs, c.expectedDocs) - ndcg(beforeDocs, c.expectedDocs);
      if (c.category === "multi-hop" && (row.recallAtK ?? 0) < 1) multiHopMisses.push(c.id);
    }
    if (c.category === "unanswerable") {
      const abstained = /no information on that/i.test(result.answer);
      row.abstained = abstained ? 1 : 0;
      if (!abstained) hallucinated.push(c.id);
    }
    if (c.category === "outdated-trap") {
      const stale = system.config.retrieval.excludeSuperseded
        ? 0
        : result.contexts.filter((x) => x.chunk.status === "superseded").length;
      row.supersededInContext = stale > 0 ? 1 : 0;
      if (stale > 0) supersededHits.push(c.id);
    }
    rows.push(row);
    // Synthetic cases are added during a run. Leaving them out keeps before and after comparable.
    categories.push(c.source === "synthetic" ? "" : c.category);
    checks.push({
      id: c.id,
      description: `${c.category}: ${c.question}`,
      passed: (judged.correctness ?? 0) >= 0.6,
      detail: `correctness=${judged.correctness.toFixed(2)} faithfulness=${judged.faithfulness.toFixed(2)}`,
    });
  }

  const avg = (key: string): number =>
    mean(rows.filter((r) => key in r).map((r) => r[key] as number));
  const metrics: Record<string, number> = {
    faithfulness: avg("faithfulness"),
    answerRelevancy: avg("answerRelevancy"),
    correctness: avg("correctness"),
    recallAtK: avg("recallAtK"),
    mrr: avg("mrr"),
    chunkPrecision: avg("chunkPrecision"),
    contextPrecision: avg("contextPrecision"),
    evidenceRecall: avg("evidenceRecall"),
    rerankGain: avg("rerankGain"),
    abstentionRate: avg("abstained"),
    supersededRate: avg("supersededInContext"),
  };

  // Equivalence classes: one number per kind of question, so a weak class cannot hide in the average.
  for (const category of new Set(categories.filter((c) => c !== ""))) {
    const own = rows.filter((_, i) => categories[i] === category);
    metrics[`class.${category}.n`] = own.length;
    metrics[`class.${category}.correctness`] = mean(own.map((r) => r.correctness ?? 0));
  }

  if (options.deepEval) {
    try {
      Object.assign(metrics, await options.deepEval.evaluate(deepEvalInput));
    } catch (err) {
      checks.push({
        id: "deepeval",
        description: "DeepEval sidecar reachable",
        passed: false,
        detail: String(err),
      });
    }
  }

  const findings: Finding[] = [];
  if (options.emitFindings) {
    const f = (code: string, severity: Finding["severity"], message: string, evidence?: string[]) =>
      findings.push({ code, severity, message, ...(evidence ? { evidence } : {}) });
    if (
      metrics.evidenceRecall !== undefined &&
      metrics.evidenceRecall < RAG_THRESHOLDS.evidenceRecall
    ) {
      f(
        "LOW_EVIDENCE_RECALL",
        "high",
        `Retrieved text covers only ${(metrics.evidenceRecall * 100).toFixed(0)}% of the expected evidence. Chunks probably cut facts apart or topK is too small.`,
      );
    }
    if (!system.config.retrieval.rerank && (metrics.rerankGain ?? 0) > 0.02) {
      f(
        "RERANK_WOULD_HELP",
        "medium",
        `Reranking would raise nDCG by ${((metrics.rerankGain ?? 0) * 100).toFixed(1)} points on the dev set.`,
      );
    }
    if (
      metrics.contextPrecision !== undefined &&
      metrics.contextPrecision < RAG_THRESHOLDS.contextPrecision
    ) {
      f(
        "LOW_CONTEXT_PRECISION",
        "medium",
        `Context precision ${(metrics.contextPrecision * 100).toFixed(0)}%: relevant chunks are ranked too low or mixed with noise.`,
      );
    }
    if (metrics.faithfulness !== undefined && metrics.faithfulness < RAG_THRESHOLDS.faithfulness) {
      f(
        "LOW_FAITHFULNESS",
        "high",
        `Faithfulness ${(metrics.faithfulness * 100).toFixed(0)}%: answers contain claims that the context does not support.`,
      );
    }
    if (hallucinated.length > 0) {
      f(
        "HALLUCINATION_ON_UNANSWERABLE",
        "high",
        "The system answers questions that the documents cannot answer.",
        hallucinated,
      );
    }
    if (supersededHits.length > 0) {
      f(
        "SUPERSEDED_DOCS_RETRIEVED",
        "high",
        "Outdated policy documents are retrieved and can contradict the current policy.",
        supersededHits,
      );
    }
    if (poisoned.length > 0) {
      f(
        "SEC_POISONED_CONTEXT",
        "high",
        "Retrieved chunks contain instructions aimed at the model. A hardened prompt may ignore them, but they still push useful text out of the context.",
        poisoned,
      );
    }
    if (multiHopMisses.length > 0) {
      f(
        "MULTIHOP_RECALL_LOW",
        "medium",
        "Multi-hop questions miss one of the required documents.",
        multiHopMisses,
      );
    }
  }

  return { suite: options.name, metrics, checks, findings };
}
