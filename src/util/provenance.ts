import { createHash } from "node:crypto";

/** One model that took part in a measurement. */
export interface ModelRef {
  role: string;
  name: string;
  /** Identifies the exact weights. null when the server cannot tell. */
  digest: string | null;
}

/** Says what a result was measured with, so two results can be compared later. */
export interface Provenance {
  createdAt: string;
  commit: string | null;
  containerDigest: string | null;
  seed: number | null;
  promptHash: string;
  datasetHash: string;
  trainingDataHash?: string;
  models: ModelRef[];
}

export type ProvenanceInput = Omit<Provenance, "createdAt" | "commit" | "containerDigest">;

/** SHA-256 of a text, or of the JSON form of any other value. */
export function contentHash(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return createHash("sha256").update(text).digest("hex");
}

/** Adds what the environment knows. CI sets GITHUB_SHA, a deployment may set CONTAINER_DIGEST. */
export function buildProvenance(
  input: ProvenanceInput,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): Provenance {
  return {
    createdAt: now.toISOString(),
    commit: env.GITHUB_SHA || env.GIT_COMMIT || null,
    containerDigest: env.CONTAINER_DIGEST || null,
    ...input,
  };
}

interface OllamaTags {
  models?: { name: string; digest: string }[];
}

/** The digest Ollama reports for a model, or null when this is no Ollama or the model is unknown. */
export async function ollamaDigest(
  baseUrl: string,
  model: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const root = baseUrl.replace(/\/v1\/?$/, "").replace(/\/$/, "");
  try {
    const response = await fetchImpl(`${root}/api/tags`, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) {
      return null;
    }
    const { models = [] } = (await response.json()) as OllamaTags;
    const found = models.find((entry) => entry.name === model || entry.name === `${model}:latest`);
    return found?.digest ?? null;
  } catch {
    return null;
  }
}
