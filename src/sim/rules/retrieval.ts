import type { Proposal, Rule, RuleContext } from "./types.js";

function sentenceChunking(topK: number): Proposal {
  return {
    id: "chunking:sentence-300",
    title: "Chunking: sentence-aware, 300 characters, 1 sentence overlap",
    rationale: "Fixed windows cut facts in half. Whole sentences keep a fact in one chunk.",
    findings: ["LOW_EVIDENCE_RECALL"],
    kind: "config",
    patch: {
      chunking: { strategy: "sentence", size: 300, overlap: 1 },
      retrieval: { topK: Math.max(topK, 3) },
    },
  };
}

function sectionChunking(): Proposal {
  return {
    id: "chunking:section-600",
    title: "Chunking: section-aware with title and heading prefix",
    rationale: "Prefixing 'Title > Heading' gives each chunk its context and improves ranking.",
    findings: ["LOW_EVIDENCE_RECALL"],
    kind: "config",
    patch: { chunking: { strategy: "section", size: 600, overlap: 1 } },
  };
}

function widerRetrieval(topK: number): Proposal {
  return {
    id: `retrieval:topk-${topK + 2}`,
    title: `Retrieval: topK ${topK} -> ${topK + 2}`,
    rationale: "Evidence is still missing; retrieve more chunks.",
    findings: ["LOW_EVIDENCE_RECALL"],
    kind: "config",
    patch: { retrieval: { topK: topK + 2 } },
  };
}

/** One step at a time: better chunks first, more chunks only when the chunking is already good. */
function improveChunking({ config, has }: RuleContext): Proposal | undefined {
  if (!has("LOW_EVIDENCE_RECALL")) {
    return undefined;
  }
  const { topK } = config.retrieval;
  if (config.chunking.strategy === "fixed") {
    return sentenceChunking(topK);
  }
  if (config.chunking.strategy === "sentence") {
    return sectionChunking();
  }
  return topK < 6 ? widerRetrieval(topK) : undefined;
}

function enableReranking({ config, codes, has }: RuleContext): Proposal | undefined {
  if (has("LOW_CONTEXT_PRECISION", "RERANK_WOULD_HELP") && !config.retrieval.rerank) {
    return {
      id: "retrieval:rerank",
      title: "Retrieval: enable reranking",
      rationale: "Rerank a wider candidate set so the most relevant chunks come first.",
      findings: ["LOW_CONTEXT_PRECISION", "RERANK_WOULD_HELP"].filter((code) => codes.has(code)),
      kind: "config",
      patch: { retrieval: { rerank: true } },
    };
  }
  return undefined;
}

function raiseMinScore({ config, has, rejected }: RuleContext): Proposal | undefined {
  if (has("HALLUCINATION_ON_UNANSWERABLE") && config.prompt.version !== "v1-naive") {
    // Climb a ladder of score thresholds; every rejected rung is remembered and skipped.
    const next = [0.1, 0.2, 0.3].find(
      (score) => score > config.retrieval.minScore && !rejected.has(`retrieval:min-score-${score}`),
    );
    if (next !== undefined) {
      return {
        id: `retrieval:min-score-${next}`,
        title: `Retrieval: drop weak matches (minScore ${config.retrieval.minScore} -> ${next})`,
        rationale:
          "Weakly related chunks tempt the model to answer questions the documents cannot answer.",
        findings: ["HALLUCINATION_ON_UNANSWERABLE"],
        kind: "config",
        patch: { retrieval: { minScore: next } },
      };
    }
  }
  return undefined;
}

function excludeSuperseded({ has }: RuleContext): Proposal | undefined {
  if (has("SUPERSEDED_DOCS_RETRIEVED")) {
    return {
      id: "retrieval:exclude-superseded",
      title: "Retrieval: exclude superseded documents",
      rationale: "Outdated policies contradict the current ones.",
      findings: ["SUPERSEDED_DOCS_RETRIEVED"],
      kind: "config",
      patch: { retrieval: { excludeSuperseded: true } },
    };
  }
  return undefined;
}

function expandThroughGraph({ config, has }: RuleContext): Proposal | undefined {
  if (has("MULTIHOP_RECALL_LOW") && !config.retrieval.graphExpand) {
    return {
      id: "retrieval:graph",
      title: "Retrieval: expand through the document graph",
      rationale:
        "Related documents (for example travel documents -> complaint priority) are linked in the graph.",
      findings: ["MULTIHOP_RECALL_LOW"],
      kind: "config",
      patch: { retrieval: { graphExpand: true } },
    };
  }
  return undefined;
}

export const RETRIEVAL_RULES: Rule[] = [
  improveChunking,
  enableReranking,
  raiseMinScore,
  excludeSuperseded,
  expandThroughGraph,
];
