import type { Rule } from "./types.js";

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Term overlap on shared word stems. Enough for a handful of mock terms, no embeddings needed. */
export function searchRules(question: string, rules: readonly Rule[], topK: number): Rule[] {
  const stems = new Set(
    tokenize(question)
      .filter((t) => t.length > 3)
      .map((t) => t.slice(0, 5)),
  );
  return rules
    .map((rule) => {
      const title = tokenize(rule.title).map((t) => t.slice(0, 5));
      const body = tokenize(rule.text).map((t) => t.slice(0, 5));
      const score =
        title.filter((t) => stems.has(t)).length * 3 + body.filter((t) => stems.has(t)).length;
      return { rule, score };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.rule.id.localeCompare(b.rule.id))
    .slice(0, topK)
    .map((hit) => hit.rule);
}
