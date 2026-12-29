import type { Rule } from "./types.js";

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

const STEM_LENGTH = 5;
/** Shorter words of a question ("the", "can") say nothing about its topic. */
const MIN_TERM_LENGTH = 4;
const TITLE_WEIGHT = 3;

const stemOf = (term: string): string => term.slice(0, STEM_LENGTH);

/** Term overlap on shared word stems. Enough for a handful of mock terms, no embeddings needed. */
export function searchRules(question: string, rules: readonly Rule[], topK: number): Rule[] {
  const wanted = new Set(
    tokenize(question)
      .filter((term) => term.length >= MIN_TERM_LENGTH)
      .map(stemOf),
  );
  const countMatches = (text: string) =>
    tokenize(text).filter((term) => wanted.has(stemOf(term))).length;
  return rules
    .map((rule) => ({
      rule,
      score: countMatches(rule.title) * TITLE_WEIGHT + countMatches(rule.text),
    }))
    .filter((hit) => hit.score > 0)
    .sort(
      (first, second) => second.score - first.score || first.rule.id.localeCompare(second.rule.id),
    )
    .slice(0, topK)
    .map((hit) => hit.rule);
}
