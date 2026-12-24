import type { Rule } from "./types.js";

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Term overlap on shared word stems. Enough for a handful of mock terms, no embeddings needed. */
export function searchRules(question: string, rules: readonly Rule[], topK: number): Rule[] {
  const stems = new Set(
    tokenize(question)
      .filter((term) => term.length > 3)
      .map((term) => term.slice(0, 5)),
  );
  return rules
    .map((rule) => {
      const title = tokenize(rule.title).map((term) => term.slice(0, 5));
      const body = tokenize(rule.text).map((term) => term.slice(0, 5));
      const score =
        title.filter((term) => stems.has(term)).length * 3 +
        body.filter((term) => stems.has(term)).length;
      return { rule, score };
    })
    .filter((hit) => hit.score > 0)
    .sort(
      (first, second) => second.score - first.score || first.rule.id.localeCompare(second.rule.id),
    )
    .slice(0, topK)
    .map((hit) => hit.rule);
}
