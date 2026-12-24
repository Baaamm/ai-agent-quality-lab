import { contentTerms } from "../util/text.js";
import type { ScoredChunk } from "./types.js";

export interface Reranker {
  rerank(query: string, candidates: ScoredChunk[]): Promise<ScoredChunk[]>;
}

/**
 * Lexical reranker: combines the dense score with a BM25-style term score computed over the
 * candidate set. It stands in for a cross-encoder so the simulation works without extra models;
 * the interface allows swapping in a model-based reranker.
 */
export class LexicalReranker implements Reranker {
  async rerank(query: string, candidates: ScoredChunk[]): Promise<ScoredChunk[]> {
    if (candidates.length === 0) {
      return candidates;
    }
    const queryTerms = [...new Set(contentTerms(query))];
    const docs = candidates.map((candidate) => contentTerms(candidate.chunk.text));
    const avgLen = docs.reduce((sum, terms) => sum + terms.length, 0) / docs.length || 1;
    const documentFrequency = new Map<string, number>();
    for (const documentTerms of docs) {
      for (const term of new Set(documentTerms)) {
        documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
      }
    }

    const saturation = 1.2;
    const lengthWeight = 0.75;
    const lexical = docs.map((terms) => {
      let score = 0;
      for (const term of queryTerms) {
        const termCount = terms.filter((other) => other === term).length;
        if (termCount === 0) {
          continue;
        }
        const idf = Math.log(
          1 +
            (docs.length - (documentFrequency.get(term) ?? 0) + 0.5) /
              ((documentFrequency.get(term) ?? 0) + 0.5),
        );
        score +=
          (idf * (termCount * (saturation + 1))) /
          (termCount + saturation * (1 - lengthWeight + (lengthWeight * terms.length) / avgLen));
      }
      return score;
    });
    const max = Math.max(...lexical, 1e-9);
    return candidates
      .map((candidate, i) => ({
        ...candidate,
        score: 0.4 * candidate.score + 0.6 * ((lexical[i] ?? 0) / max),
      }))
      .sort(
        (first, second) =>
          second.score - first.score || first.chunk.id.localeCompare(second.chunk.id),
      );
  }
}
