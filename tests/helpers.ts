import { loadTestData } from "../src/eval/golden.js";
import { type Corpus, createOfflineBackends } from "../src/eval/system.js";
import { loadDocs, loadEdges } from "../src/rag/docs.js";

export const DATA = new URL("../data", import.meta.url).pathname;

export async function loadCorpus(): Promise<Corpus> {
  return {
    docs: await loadDocs(`${DATA}/docs`),
    edges: await loadEdges(`${DATA}/graph/edges.json`),
  };
}

export async function offlineContext() {
  return {
    backends: createOfflineBackends(),
    corpus: await loadCorpus(),
    data: await loadTestData(`${DATA}/golden`),
  };
}
