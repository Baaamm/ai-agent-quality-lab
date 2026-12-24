import { z } from "zod";

const responseSchema = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      scores: z.record(z.string(), z.number().nullable()),
      reasons: z.record(z.string(), z.string()).optional(),
    }),
  ),
});

export interface DeepEvalCase {
  id: string;
  question: string;
  answer: string;
  contexts: string[];
  expectedAnswer: string;
}

/** HTTP client for the DeepEval sidecar (DeepEval is Python-only, Apache-2.0). */
export class DeepEvalClient {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async evaluate(cases: DeepEvalCase[]): Promise<Record<string, number>> {
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}/evaluate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cases }),
      signal: AbortSignal.timeout(30 * 60_000),
    });
    if (!res.ok) {
      throw new Error(`DeepEval sidecar returned HTTP ${res.status}`);
    }
    const parsed = responseSchema.parse(await res.json());
    const sums = new Map<string, { total: number; n: number }>();
    for (const r of parsed.results) {
      for (const [metric, value] of Object.entries(r.scores)) {
        if (value === null) {
          continue;
        }
        const s = sums.get(metric) ?? { total: 0, n: 0 };
        s.total += value;
        s.n += 1;
        sums.set(metric, s);
      }
    }
    return Object.fromEntries([...sums].map(([k, v]) => [`deepeval.${k}`, v.total / v.n]));
  }
}
