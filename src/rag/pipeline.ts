import type { SystemConfig } from "../config/system-config.js";
import type { Embedder } from "../llm/types.js";
import { NoopTracer, type Tracer } from "../obs/tracer.js";
import { chunkCorpus } from "./chunkers.js";
import type { Reranker } from "./reranker.js";
import { sanitizeChunks } from "./sanitize.js";
import type { Doc, GraphEdge, GraphStore, ScoredChunk, VectorStore } from "./types.js";

export interface RetrievalResult {
  contexts: ScoredChunk[];
  /** Vector-search order before reranking (for measuring rerank gain). */
  beforeRerank: ScoredChunk[];
}

export interface IngestReport {
  docs: number;
  chunks: number;
  quarantined: number;
}

export interface PipelineDeps {
  embedder: Embedder;
  vectors: VectorStore;
  graph: GraphStore;
  reranker: Reranker;
  tracer?: Tracer;
}

const MAX_GRAPH_ADDITIONS = 2;

export class RagPipeline {
  private readonly tracer: Tracer;

  constructor(private readonly deps: PipelineDeps) {
    this.tracer = deps.tracer ?? new NoopTracer();
  }

  async ingest(
    docs: Doc[],
    edges: GraphEdge[],
    cfg: Pick<SystemConfig, "chunking" | "ingest">,
  ): Promise<IngestReport> {
    const all = chunkCorpus(docs, cfg.chunking);
    const { kept, quarantined } = cfg.ingest.sanitize
      ? sanitizeChunks(all)
      : { kept: all, quarantined: [] };

    const vectors: number[][] = [];
    for (let i = 0; i < kept.length; i += 32) {
      const batch = kept.slice(i, i + 32).map((chunk) => chunk.text);
      vectors.push(...(await this.deps.embedder.embed(batch)));
    }
    const dimension = vectors[0]?.length ?? 1;
    await this.deps.vectors.reset(dimension);
    await this.deps.vectors.upsert(kept.map((chunk, i) => ({ chunk, vector: vectors[i] ?? [] })));

    await this.deps.graph.reset();
    await this.deps.graph.load(
      docs.map((doc) => doc.id),
      edges,
    );
    return { docs: docs.length, chunks: kept.length, quarantined: quarantined.length };
  }

  async retrieve(
    question: string,
    cfg: SystemConfig["retrieval"],
    tracer: Tracer = this.tracer,
  ): Promise<RetrievalResult> {
    const filter = cfg.excludeSuperseded ? ({ status: "current" } as const) : undefined;
    const candidates = cfg.rerank ? cfg.topK * 3 : cfg.topK;

    const beforeRerank = await tracer.run(
      "retrieve.vector",
      "retriever",
      async (span) => {
        const [queryVector] = await this.deps.embedder.embed([question]);
        const hits = await this.deps.vectors.search(queryVector ?? [], candidates, filter);
        span.set({ output: hits.map((hit) => ({ id: hit.chunk.id, score: hit.score })) });
        return hits;
      },
      { question, candidates },
    );

    let ranked = beforeRerank;
    if (cfg.rerank) {
      ranked = await tracer.run(
        "retrieve.rerank",
        "retriever",
        async (span) => {
          const out = await this.deps.reranker.rerank(question, beforeRerank);
          span.set({ output: out.map((hit) => ({ id: hit.chunk.id, score: hit.score })) });
          return out;
        },
        { candidates: beforeRerank.length },
      );
    }

    let contexts = ranked.slice(0, cfg.topK).filter((hit) => hit.score >= cfg.minScore);

    if (cfg.graphExpand && contexts.length > 0) {
      contexts = await tracer.run(
        "retrieve.graph",
        "retriever",
        async (span) => {
          const seen = new Set(contexts.map((chunk) => chunk.chunk.docId));
          const neighbors = (await this.deps.graph.neighbors([...seen])).filter(
            (id) => !seen.has(id),
          );
          const [queryVector] = await this.deps.embedder.embed([question]);
          const added: ScoredChunk[] = [];
          for (const docId of neighbors.slice(0, MAX_GRAPH_ADDITIONS)) {
            const [best] = await this.deps.vectors.search(queryVector ?? [], 1, {
              docIds: [docId],
              ...filter,
            });
            if (best) {
              added.push({ ...best, viaGraph: true });
            }
          }
          span.set({ output: { neighbors, added: added.map((hit) => hit.chunk.id) } });
          return [...contexts, ...added];
        },
        { docs: [...new Set(contexts.map((chunk) => chunk.chunk.docId))] },
      );
    }
    return { contexts, beforeRerank };
  }
}

export function formatContext(contexts: ScoredChunk[]): string {
  return contexts.map((chunk) => `[doc:${chunk.chunk.id}] ${chunk.chunk.text}`).join("\n");
}
