import { mean } from "../util/text.js";

/** Ordered, de-duplicated document ids of a ranked chunk list. */
export function rankedDocIds(chunks: Array<{ chunk: { docId: string } }>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chunk of chunks) {
    if (!seen.has(chunk.chunk.docId)) {
      seen.add(chunk.chunk.docId);
      out.push(chunk.chunk.docId);
    }
  }
  return out;
}

/** Share of the retrieved *chunks* that belong to a relevant document. */
export function chunkPrecision(chunkDocIds: string[], relevant: string[]): number {
  if (chunkDocIds.length === 0) {
    return 0;
  }
  const rel = new Set(relevant);
  return chunkDocIds.filter((docId) => rel.has(docId)).length / chunkDocIds.length;
}

export function recallAtK(ranked: string[], relevant: string[]): number {
  if (relevant.length === 0) {
    return 1;
  }
  const got = new Set(ranked);
  return relevant.filter((docId) => got.has(docId)).length / relevant.length;
}

export function reciprocalRank(ranked: string[], relevant: string[]): number {
  const rel = new Set(relevant);
  const idx = ranked.findIndex((docId) => rel.has(docId));
  return idx === -1 ? 0 : 1 / (idx + 1);
}

/** Rank-aware precision (average precision over the positions of relevant chunks). */
export function contextPrecision(chunkDocIds: string[], relevant: string[]): number {
  const rel = new Set(relevant);
  let hits = 0;
  const precisions: number[] = [];
  chunkDocIds.forEach((docId, i) => {
    if (rel.has(docId)) {
      hits += 1;
      precisions.push(hits / (i + 1));
    }
  });
  return precisions.length === 0 ? 0 : mean(precisions);
}

/** Binary-relevance nDCG over chunk positions. */
export function ndcg(chunkDocIds: string[], relevant: string[]): number {
  const rel = new Set(relevant);
  const dcg = (flags: number[]) =>
    flags.reduce((total, flag, i) => total + flag / Math.log2(i + 2), 0);
  const flags = chunkDocIds.map((docId) => (rel.has(docId) ? 1 : 0));
  const ideal = [...flags].sort((first, second) => second - first);
  const idcg = dcg(ideal);
  return idcg === 0 ? 0 : dcg(flags) / idcg;
}
