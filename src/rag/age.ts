import pg from "pg";
import type { GraphEdge, GraphStore } from "./types.js";

const GRAPH = "handbook_graph";
/** Ids are interpolated into Cypher, so only a conservative character set is allowed. */
const SAFE_ID = /^[A-Za-z0-9_-]+$/;
const SAFE_REL = /^[A-Za-z0-9_]+$/;

function assertSafe(value: string, pattern: RegExp, what: string): string {
  if (!pattern.test(value)) {
    throw new Error(`Unsafe ${what} for graph query: ${value}`);
  }
  return value;
}

/**
 * Graph store on Apache AGE (Apache-2.0): openCypher inside PostgreSQL.
 * Chosen instead of Neo4j Community because that is GPLv3.
 */
export class AgeGraphStore implements GraphStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({ connectionString, max: 4 });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async withClient<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("CREATE EXTENSION IF NOT EXISTS age");
      await client.query("LOAD 'age'");
      await client.query('SET search_path = ag_catalog, "$user", public');
      return await fn(client);
    } finally {
      client.release();
    }
  }

  async reset(): Promise<void> {
    await this.withClient(async (c) => {
      const exists = await c.query("SELECT 1 FROM ag_catalog.ag_graph WHERE name = $1", [GRAPH]);
      if (exists.rowCount) {
        await c.query("SELECT drop_graph($1, true)", [GRAPH]);
      }
      await c.query("SELECT create_graph($1)", [GRAPH]);
    });
  }

  async load(docIds: string[], edges: GraphEdge[]): Promise<void> {
    await this.withClient(async (c) => {
      for (const id of docIds) {
        assertSafe(id, SAFE_ID, "doc id");
        await c.query(
          `SELECT * FROM cypher('${GRAPH}', $$ MERGE (:Doc {id: '${id}'}) $$) AS (r agtype)`,
        );
      }
      for (const e of edges) {
        assertSafe(e.from, SAFE_ID, "doc id");
        assertSafe(e.to, SAFE_ID, "doc id");
        assertSafe(e.rel, SAFE_REL, "relation");
        await c.query(
          `SELECT * FROM cypher('${GRAPH}', $$
             MATCH (a:Doc {id: '${e.from}'}), (b:Doc {id: '${e.to}'})
             MERGE (a)-[:RELATED {type: '${e.rel}'}]->(b)
           $$) AS (r agtype)`,
        );
      }
    });
  }

  async neighbors(docIds: string[]): Promise<string[]> {
    if (docIds.length === 0) {
      return [];
    }
    const list = docIds.map((id) => `'${assertSafe(id, SAFE_ID, "doc id")}'`).join(", ");
    return this.withClient(async (c) => {
      const res = await c.query<{ id: string }>(
        `SELECT * FROM cypher('${GRAPH}', $$
           MATCH (a:Doc)-[:RELATED]-(b:Doc) WHERE a.id IN [${list}] RETURN DISTINCT b.id
         $$) AS (id agtype)`,
      );
      const own = new Set(docIds);
      return res.rows
        .map((r) => JSON.parse(String(r.id)) as string)
        .filter((id) => !own.has(id))
        .sort();
    });
  }
}
