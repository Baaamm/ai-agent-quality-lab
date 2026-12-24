import { z } from "zod";
import type { Chunk, ScoredChunk, SearchFilter, VectorStore } from "./types.js";

const searchResponse = z.object({
  result: z.array(
    z.object({
      score: z.number(),
      payload: z.object({
        chunkId: z.string(),
        docId: z.string(),
        ordinal: z.number(),
        heading: z.string(),
        text: z.string(),
        status: z.enum(["current", "superseded"]),
      }),
    }),
  ),
});

/** Qdrant over its REST API (Apache-2.0). Plain fetch, no client library. */
export class QdrantVectorStore implements VectorStore {
  constructor(
    private readonly baseUrl: string,
    private readonly collection: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async reset(dimension: number): Promise<void> {
    await this.request("DELETE", `/collections/${this.collection}`, undefined, [200, 404]);
    await this.request("PUT", `/collections/${this.collection}`, {
      vectors: { size: dimension, distance: "Cosine" },
    });
  }

  async upsert(items: Array<{ chunk: Chunk; vector: number[] }>): Promise<void> {
    const points = items.map(({ chunk, vector }, i) => ({
      id: i + 1,
      vector,
      payload: {
        chunkId: chunk.id,
        docId: chunk.docId,
        ordinal: chunk.ordinal,
        heading: chunk.heading,
        text: chunk.text,
        status: chunk.status,
      },
    }));
    for (let i = 0; i < points.length; i += 128) {
      await this.request("PUT", `/collections/${this.collection}/points?wait=true`, {
        points: points.slice(i, i + 128),
      });
    }
  }

  async search(vector: number[], limit: number, filter?: SearchFilter): Promise<ScoredChunk[]> {
    const must: unknown[] = [];
    if (filter?.status) {
      must.push({ key: "status", match: { value: filter.status } });
    }
    if (filter?.docIds) {
      must.push({ key: "docId", match: { any: filter.docIds } });
    }
    const json = await this.request("POST", `/collections/${this.collection}/points/search`, {
      vector,
      limit,
      with_payload: true,
      ...(must.length > 0 ? { filter: { must } } : {}),
    });
    return searchResponse.parse(json).result.map((result) => ({
      score: result.score,
      chunk: {
        id: result.payload.chunkId,
        docId: result.payload.docId,
        ordinal: result.payload.ordinal,
        heading: result.payload.heading,
        text: result.payload.text,
        status: result.payload.status,
      },
    }));
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    okStatuses: number[] = [200],
  ): Promise<unknown> {
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, "")}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    if (!okStatuses.includes(res.status)) {
      throw new Error(`Qdrant ${method} ${path} failed: HTTP ${res.status} ${await res.text()}`);
    }
    return res.status === 200 ? ((await res.json()) as unknown) : undefined;
  }
}
