import { z } from "zod";
import { mean } from "../util/text.js";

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
    return averageByMetric(responseSchema.parse(await res.json()).results);
  }
}

/** Mean per metric over all cases. A case the sidecar could not score (null) is left out. */
function averageByMetric(
  results: z.infer<typeof responseSchema>["results"],
): Record<string, number> {
  const values = new Map<string, number[]>();
  for (const result of results) {
    for (const [metric, value] of Object.entries(result.scores)) {
      if (value !== null) {
        values.set(metric, [...(values.get(metric) ?? []), value]);
      }
    }
  }
  return Object.fromEntries([...values].map(([metric, all]) => [`deepeval.${metric}`, mean(all)]));
}
