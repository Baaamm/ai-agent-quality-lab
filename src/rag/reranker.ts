import { contentTerms } from "../util/text.js";
import type { ScoredChunk } from "./types.js";

export interface Reranker {
  rerank(query: string, candidates: ScoredChunk[]): Promise<ScoredChunk[]>;
}

// The usual BM25 parameters: how fast repeated words stop counting and how much length matters.
const SATURATION = 1.2;
const LENGTH_WEIGHT = 0.75;
/** Share of the final score that comes from the vector search and from the words. */
const DENSE_SHARE = 0.4;
const LEXICAL_SHARE = 0.6;

/** BM25 score of every document for the query terms, with statistics from these documents only. */
function bm25Scores(queryTerms: string[], docs: string[][]): number[] {
  const averageLength = docs.reduce((sum, terms) => sum + terms.length, 0) / docs.length || 1;
  const documentFrequency = new Map<string, number>();
  for (const documentTerms of docs) {
    for (const term of new Set(documentTerms)) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }
  const rarity = (term: string): number => {
    const frequency = documentFrequency.get(term) ?? 0;
    return Math.log(1 + (docs.length - frequency + 0.5) / (frequency + 0.5));
  };

  return docs.map((terms) => {
    const lengthPenalty = 1 - LENGTH_WEIGHT + (LENGTH_WEIGHT * terms.length) / averageLength;
    let score = 0;
    for (const term of queryTerms) {
      const count = terms.filter((other) => other === term).length;
      if (count > 0) {
        score += (rarity(term) * (count * (SATURATION + 1))) / (count + SATURATION * lengthPenalty);
      }
    }
    return score;
  });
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
    const lexical = bm25Scores(queryTerms, docs);
    const highest = Math.max(...lexical, 1e-9);
    return candidates
      .map((candidate, index) => ({
        ...candidate,
        score: DENSE_SHARE * candidate.score + LEXICAL_SHARE * ((lexical[index] ?? 0) / highest),
      }))
      .sort(
        (first, second) =>
          second.score - first.score || first.chunk.id.localeCompare(second.chunk.id),
      );
  }
}
