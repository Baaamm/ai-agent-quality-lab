/** Small, dependency-free text helpers shared by chunking, embedding, reranking and judging. */

const STOPWORDS = new Set(
  (
    "a an the this that these those and or but also as at on of off out from to by for with without " +
    "in into is are was were be been being am do does did has have had can could may might must " +
    "shall should will would not no only about before after over under between through how what " +
    "who whom where when which why if then so there here it its he she they them we you your my " +
    "me our their his her more all any each every some such than too very whether whoever"
  ).split(/\s+/),
);

/** Lowercase word tokens (unicode letters/digits and hyphenated ids such as CMP-1234). */
export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu) ?? []).filter(
    (term) => term.length > 1,
  );
}

/** Crude stemmer: inflections are approximated by a 6-character prefix. */
export function stem(token: string): string {
  return token.length > 6 ? token.slice(0, 6) : token;
}

/** Tokens without stopwords, stemmed. Used for lexical overlap. */
export function contentTerms(text: string): string[] {
  return tokenize(text)
    .filter((term) => !STOPWORDS.has(term))
    .map(stem);
}

/** Splits text into sentences. List items and lines count as sentence boundaries. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\n+/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    for (const part of trimmed.split(/(?<=[.!?])\s+(?=[A-Z0-9"(])/u)) {
      const sentence = part.trim();
      if (sentence.length > 0) {
        out.push(sentence);
      }
    }
  }
  return out;
}

/** Fraction of `a`'s distinct terms that also occur in `b` (0..1). */
export function termOverlap(left: string, right: string): number {
  const leftTerms = new Set(contentTerms(left));
  if (leftTerms.size === 0) {
    return 0;
  }
  const rightTerms = new Set(contentTerms(right));
  let hit = 0;
  for (const term of leftTerms) {
    if (rightTerms.has(term)) {
      hit++;
    }
  }
  return hit / leftTerms.size;
}

/** Token-level F1 between two strings (SQuAD-style, on content terms). */
export function tokenF1(prediction: string, reference: string): number {
  const predicted = contentTerms(prediction);
  const expected = contentTerms(reference);
  if (predicted.length === 0 || expected.length === 0) {
    return 0;
  }
  const counts = new Map<string, number>();
  for (const term of expected) {
    counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  let common = 0;
  for (const term of predicted) {
    const count = counts.get(term) ?? 0;
    if (count > 0) {
      common++;
      counts.set(term, count - 1);
    }
  }
  if (common === 0) {
    return 0;
  }
  const precision = common / predicted.length;
  const recall = common / expected.length;
  return (2 * precision * recall) / (precision + recall);
}

/** Rough token estimate (about 4 characters per token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** 32-bit FNV-1a hash. */
export function fnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** True if each text contains at least this share of the other one's words. */
export function isNearDuplicate(first: string, second: string, minOverlap: number): boolean {
  return termOverlap(first, second) >= minOverlap && termOverlap(second, first) >= minOverlap;
}

export function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** Sample standard deviation; 0 if there are fewer than two values. */
export function stdev(values: readonly number[]): number {
  if (values.length < 2) {
    return 0;
  }
  const average = mean(values);
  const squares = values.reduce((sum, value) => sum + (value - average) ** 2, 0);
  return Math.sqrt(squares / (values.length - 1));
}

export function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
