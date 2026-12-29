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
const EMBEDDING_BATCH = 32;
/** The reranker chooses from this many times more candidates than end up in the context. */
const RERANK_CANDIDATE_FACTOR = 3;

const scoresOf = (hits: ScoredChunk[]) =>
  hits.map((hit) => ({ id: hit.chunk.id, score: hit.score }));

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
    const chunks = chunkCorpus(docs, cfg.chunking);
    const { kept, quarantined } = cfg.ingest.sanitize
      ? sanitizeChunks(chunks)
      : { kept: chunks, quarantined: [] };

    const vectors = await this.embedInBatches(kept.map((chunk) => chunk.text));
    await this.deps.vectors.reset(vectors[0]?.length ?? 1);
    await this.deps.vectors.upsert(
      kept.map((chunk, index) => ({ chunk, vector: vectors[index] ?? [] })),
    );

    await this.deps.graph.reset();
    await this.deps.graph.load(
      docs.map((doc) => doc.id),
      edges,
    );
    return { docs: docs.length, chunks: kept.length, quarantined: quarantined.length };
  }

  private async embedInBatches(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let start = 0; start < texts.length; start += EMBEDDING_BATCH) {
      const batch = texts.slice(start, start + EMBEDDING_BATCH);
      vectors.push(...(await this.deps.embedder.embed(batch)));
    }
    return vectors;
  }

  async retrieve(
    question: string,
    cfg: SystemConfig["retrieval"],
    tracer: Tracer = this.tracer,
  ): Promise<RetrievalResult> {
    const beforeRerank = await this.searchVectors(question, cfg, tracer);
    const ranked = cfg.rerank ? await this.rerank(question, beforeRerank, tracer) : beforeRerank;
    const best = ranked.slice(0, cfg.topK).filter((hit) => hit.score >= cfg.minScore);
    const contexts =
      cfg.graphExpand && best.length > 0
        ? await this.expandThroughGraph(question, best, cfg, tracer)
        : best;
    return { contexts, beforeRerank };
  }

  private searchVectors(
    question: string,
    cfg: SystemConfig["retrieval"],
    tracer: Tracer,
  ): Promise<ScoredChunk[]> {
    const candidates = cfg.rerank ? cfg.topK * RERANK_CANDIDATE_FACTOR : cfg.topK;
    return tracer.run(
      "retrieve.vector",
      "retriever",
      async (span) => {
        const [queryVector] = await this.deps.embedder.embed([question]);
        const hits = await this.deps.vectors.search(
          queryVector ?? [],
          candidates,
          statusFilter(cfg),
        );
        span.set({ output: scoresOf(hits) });
        return hits;
      },
      { question, candidates },
    );
  }

  private rerank(question: string, hits: ScoredChunk[], tracer: Tracer): Promise<ScoredChunk[]> {
    return tracer.run(
      "retrieve.rerank",
      "retriever",
      async (span) => {
        const ranked = await this.deps.reranker.rerank(question, hits);
        span.set({ output: scoresOf(ranked) });
        return ranked;
      },
      { candidates: hits.length },
    );
  }

  /** Adds the best chunk of documents that the graph links to the documents already found. */
  private expandThroughGraph(
    question: string,
    contexts: ScoredChunk[],
    cfg: SystemConfig["retrieval"],
    tracer: Tracer,
  ): Promise<ScoredChunk[]> {
    const found = new Set(contexts.map((context) => context.chunk.docId));
    return tracer.run(
      "retrieve.graph",
      "retriever",
      async (span) => {
        const neighbors = (await this.deps.graph.neighbors([...found])).filter(
          (id) => !found.has(id),
        );
        const [queryVector] = await this.deps.embedder.embed([question]);
        const added: ScoredChunk[] = [];
        for (const docId of neighbors.slice(0, MAX_GRAPH_ADDITIONS)) {
          const [best] = await this.deps.vectors.search(queryVector ?? [], 1, {
            docIds: [docId],
            ...statusFilter(cfg),
          });
          if (best) {
            added.push({ ...best, viaGraph: true });
          }
        }
        span.set({ output: { neighbors, added: added.map((hit) => hit.chunk.id) } });
        return [...contexts, ...added];
      },
      { docs: [...found] },
    );
  }
}

const statusFilter = (cfg: SystemConfig["retrieval"]) =>
  cfg.excludeSuperseded ? ({ status: "current" } as const) : undefined;

export function formatContext(contexts: ScoredChunk[]): string {
  return contexts.map((chunk) => `[doc:${chunk.chunk.id}] ${chunk.chunk.text}`).join("\n");
}
