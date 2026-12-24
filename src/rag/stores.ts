import { cosine } from "./embedder.js";
import type {
  Chunk,
  GraphEdge,
  GraphStore,
  ScoredChunk,
  SearchFilter,
  VectorStore,
} from "./types.js";

function matches(chunk: Chunk, filter?: SearchFilter): boolean {
  if (filter?.status !== undefined && chunk.status !== filter.status) {
    return false;
  }
  if (filter?.docIds !== undefined && !filter.docIds.includes(chunk.docId)) {
    return false;
  }
  return true;
}

export class InMemoryVectorStore implements VectorStore {
  private items: Array<{ chunk: Chunk; vector: number[] }> = [];

  async reset(): Promise<void> {
    this.items = [];
  }

  async upsert(items: Array<{ chunk: Chunk; vector: number[] }>): Promise<void> {
    this.items.push(...items);
  }

  async search(vector: number[], limit: number, filter?: SearchFilter): Promise<ScoredChunk[]> {
    return this.items
      .filter((i) => matches(i.chunk, filter))
      .map((i) => ({ chunk: i.chunk, score: cosine(vector, i.vector) }))
      .sort(
        (first, second) =>
          second.score - first.score || first.chunk.id.localeCompare(second.chunk.id),
      )
      .slice(0, limit);
  }
}

export class InMemoryGraphStore implements GraphStore {
  private adjacency = new Map<string, Set<string>>();

  async reset(): Promise<void> {
    this.adjacency = new Map();
  }

  async load(docIds: string[], edges: GraphEdge[]): Promise<void> {
    for (const id of docIds) {
      if (!this.adjacency.has(id)) {
        this.adjacency.set(id, new Set());
      }
    }
    for (const edge of edges) {
      if (!this.adjacency.has(edge.from)) {
        this.adjacency.set(edge.from, new Set());
      }
      if (!this.adjacency.has(edge.to)) {
        this.adjacency.set(edge.to, new Set());
      }
      this.adjacency.get(edge.from)?.add(edge.to);
      this.adjacency.get(edge.to)?.add(edge.from);
    }
  }

  async neighbors(docIds: string[]): Promise<string[]> {
    const out = new Set<string>();
    for (const id of docIds) {
      for (const neighbor of this.adjacency.get(id) ?? []) {
        out.add(neighbor);
      }
    }
    for (const id of docIds) {
      out.delete(id);
    }
    return [...out].sort();
  }
}
