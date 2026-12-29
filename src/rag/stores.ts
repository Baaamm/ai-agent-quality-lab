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
      .filter((item) => matches(item.chunk, filter))
      .map((item) => ({ chunk: item.chunk, score: cosine(vector, item.vector) }))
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
      this.linksOf(id);
    }
    for (const edge of edges) {
      this.linksOf(edge.from).add(edge.to);
      this.linksOf(edge.to).add(edge.from);
    }
  }

  async neighbors(docIds: string[]): Promise<string[]> {
    const found = new Set(docIds.flatMap((id) => [...(this.adjacency.get(id) ?? [])]));
    for (const id of docIds) {
      found.delete(id);
    }
    return [...found].sort();
  }

  /** The documents linked to `id`. An unknown document is added without links. */
  private linksOf(id: string): Set<string> {
    const links = this.adjacency.get(id) ?? new Set<string>();
    this.adjacency.set(id, links);
    return links;
  }
}
