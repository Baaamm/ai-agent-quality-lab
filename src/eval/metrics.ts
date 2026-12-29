import { mean } from "../util/text.js";

/** Ordered, de-duplicated document ids of a ranked chunk list. */
export function rankedDocIds(chunks: Array<{ chunk: { docId: string } }>): string[] {
  return [...new Set(chunks.map((ranked) => ranked.chunk.docId))];
}

/** Share of the retrieved *chunks* that belong to a relevant document. */
export function chunkPrecision(chunkDocIds: string[], relevant: string[]): number {
  if (chunkDocIds.length === 0) {
    return 0;
  }
  const wanted = new Set(relevant);
  return chunkDocIds.filter((docId) => wanted.has(docId)).length / chunkDocIds.length;
}

export function recallAtK(ranked: string[], relevant: string[]): number {
  if (relevant.length === 0) {
    return 1;
  }
  const found = new Set(ranked);
  return relevant.filter((docId) => found.has(docId)).length / relevant.length;
}

export function reciprocalRank(ranked: string[], relevant: string[]): number {
  const wanted = new Set(relevant);
  const firstHit = ranked.findIndex((docId) => wanted.has(docId));
  return firstHit === -1 ? 0 : 1 / (firstHit + 1);
}

/** Rank-aware precision (average precision over the positions of relevant chunks). */
export function contextPrecision(chunkDocIds: string[], relevant: string[]): number {
  const wanted = new Set(relevant);
  let hits = 0;
  const precisions: number[] = [];
  chunkDocIds.forEach((docId, index) => {
    if (wanted.has(docId)) {
      hits += 1;
      precisions.push(hits / (index + 1));
    }
  });
  return precisions.length === 0 ? 0 : mean(precisions);
}

/** Binary-relevance nDCG over chunk positions. */
export function ndcg(chunkDocIds: string[], relevant: string[]): number {
  const wanted = new Set(relevant);
  const dcg = (flags: number[]) =>
    flags.reduce((total, flag, index) => total + flag / Math.log2(index + 2), 0);
  const flags = chunkDocIds.map((docId) => (wanted.has(docId) ? 1 : 0));
  const idealDcg = dcg([...flags].sort((first, second) => second - first));
  return idealDcg === 0 ? 0 : dcg(flags) / idealDcg;
}
