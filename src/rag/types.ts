export interface Doc {
  id: string;
  title: string;
  status: "current" | "superseded";
  text: string;
}

export interface Chunk {
  id: string;
  docId: string;
  ordinal: number;
  heading: string;
  text: string;
  status: "current" | "superseded";
}

export interface ScoredChunk {
  chunk: Chunk;
  score: number;
  /** Set when the chunk was added by graph expansion rather than vector search. */
  viaGraph?: boolean;
}

export interface SearchFilter {
  docIds?: string[];
  status?: "current";
}

export interface VectorStore {
  reset(dimension: number): Promise<void>;
  upsert(items: Array<{ chunk: Chunk; vector: number[] }>): Promise<void>;
  search(vector: number[], limit: number, filter?: SearchFilter): Promise<ScoredChunk[]>;
}

export interface GraphEdge {
  from: string;
  rel: string;
  to: string;
}

export interface GraphStore {
  reset(): Promise<void>;
  load(docIds: string[], edges: GraphEdge[]): Promise<void>;
  /** Documents directly connected (1 hop, either direction) to any of the given documents. */
  neighbors(docIds: string[]): Promise<string[]>;
}
