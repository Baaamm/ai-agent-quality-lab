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
    const q = [...new Set(contentTerms(query))];
    const docs = candidates.map((c) => contentTerms(c.chunk.text));
    const avgLen = docs.reduce((n, d) => n + d.length, 0) / docs.length || 1;
    const df = new Map<string, number>();
    for (const d of docs) {
      for (const t of new Set(d)) {
        df.set(t, (df.get(t) ?? 0) + 1);
      }
    }

    const k1 = 1.2;
    const b = 0.75;
    const lexical = docs.map((d) => {
      let score = 0;
      for (const term of q) {
        const tf = d.filter((t) => t === term).length;
        if (tf === 0) {
          continue;
        }
        const idf = Math.log(
          1 + (docs.length - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5),
        );
        score += (idf * (tf * (k1 + 1))) / (tf + k1 * (1 - b + (b * d.length) / avgLen));
      }
      return score;
    });
    const max = Math.max(...lexical, 1e-9);
    return candidates
      .map((c, i) => ({ ...c, score: 0.4 * c.score + 0.6 * ((lexical[i] ?? 0) / max) }))
      .sort((a, b2) => b2.score - a.score || a.chunk.id.localeCompare(b2.chunk.id));
  }
}
