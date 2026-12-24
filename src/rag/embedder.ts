import type { Embedder } from "../llm/types.js";
import { contentTerms, fnv1a } from "../util/text.js";

/**
 * Deterministic, dependency-free embedder (hashed bag of stems, sub-linear tf, L2-normalised).
 * Used for offline runs and unit tests so the simulation is reproducible without a model.
 * It is lexical, so chunking quality visibly changes retrieval quality.
 */
export class HashingEmbedder implements Embedder {
  readonly name = "hashing-embedder";
  constructor(private readonly dimension = 1024) {}

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => this.vectorize(text));
  }

  private vectorize(text: string): number[] {
    const vector = new Array<number>(this.dimension).fill(0);
    const counts = new Map<string, number>();
    for (const term of contentTerms(text)) {
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
    for (const [term, count] of counts) {
      const hash = fnv1a(term);
      const idx = hash % this.dimension;
      const sign = (hash >>> 16) & 1 ? 1 : -1;
      vector[idx] = (vector[idx] ?? 0) + sign * (1 + Math.log(count));
    }
    return normalize(vector);
  }
}

export function normalize(vector: number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm === 0 ? vector : vector.map((value) => value / norm);
}

export function cosine(left: number[], right: number[]): number {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let i = 0; i < left.length; i++) {
    const leftValue = left[i] ?? 0;
    const rightValue = right[i] ?? 0;
    dot += leftValue * rightValue;
    leftNorm += leftValue * leftValue;
    rightNorm += rightValue * rightValue;
  }
  return leftNorm === 0 || rightNorm === 0 ? 0 : dot / Math.sqrt(leftNorm * rightNorm);
}
