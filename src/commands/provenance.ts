import type { SystemConfig } from "../config/system-config.js";
import type { EvalContext } from "../sim/evaluate.js";
import {
  buildProvenance,
  contentHash,
  type ModelRef,
  ollamaDigest,
  type Provenance,
} from "../util/provenance.js";
import type { CommandContext } from "./context.js";

/** Offline everything is a built-in stand-in. Live the models come from the environment. */
async function labModels({ env, backends }: CommandContext): Promise<ModelRef[]> {
  if (backends.mode === "offline") {
    return [
      { role: "generator", name: "mock-llm", digest: null },
      { role: "embedding", name: "hashing-embedder", digest: null },
      { role: "judge", name: backends.judge.name, digest: null },
    ];
  }
  const roles = [
    { role: "generator", name: env.LLM_MODEL },
    { role: "embedding", name: env.EMBED_MODEL },
    { role: "judge", name: env.JUDGE_MODEL },
  ];
  return Promise.all(
    roles.map(async (entry) => ({
      ...entry,
      digest: await ollamaDigest(env.LLM_BASE_URL, entry.name),
    })),
  );
}

/** For the simulation and benchmark reports of the lab. */
export async function labProvenance(
  context: CommandContext,
  evalContext: Pick<EvalContext, "corpus" | "data">,
  config: SystemConfig,
): Promise<Provenance> {
  return buildProvenance({
    seed: null,
    promptHash: contentHash(config.prompt),
    datasetHash: contentHash({ data: evalContext.data, corpus: evalContext.corpus }),
    models: await labModels(context),
  });
}
