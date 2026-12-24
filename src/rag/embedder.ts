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
    return texts.map((t) => this.vectorize(t));
  }

  private vectorize(text: string): number[] {
    const v = new Array<number>(this.dimension).fill(0);
    const counts = new Map<string, number>();
    for (const term of contentTerms(text)) {
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
    for (const [term, count] of counts) {
      const h = fnv1a(term);
      const idx = h % this.dimension;
      const sign = (h >>> 16) & 1 ? 1 : -1;
      v[idx] = (v[idx] ?? 0) + sign * (1 + Math.log(count));
    }
    return normalize(v);
  }
}

export function normalize(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return norm === 0 ? v : v.map((x) => x / norm);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}
