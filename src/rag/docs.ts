import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Doc, GraphEdge } from "./types.js";

const frontmatter = /^---\n([\s\S]*?)\n---\n?/;

/** Parses `key: value` frontmatter. Intentionally tiny; no YAML dependency. */
export function parseDoc(fileName: string, raw: string): Doc {
  const match = frontmatter.exec(raw);
  const meta: Record<string, string> = {};
  if (match?.[1]) {
    for (const line of match[1].split("\n")) {
      const idx = line.indexOf(":");
      if (idx > 0) {
        meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
    }
  }
  const body = match ? raw.slice(match[0].length) : raw;
  const id = meta.id ?? fileName.replace(/\.md$/, "");
  const status = meta.status === "superseded" ? "superseded" : "current";
  return { id, title: meta.title ?? id, status, text: body.trim() };
}

export async function loadDocs(dir: string): Promise<Doc[]> {
  const files = (await readdir(dir)).filter((fileName) => fileName.endsWith(".md")).sort();
  return Promise.all(
    files.map(async (fileName) => parseDoc(fileName, await readFile(join(dir, fileName), "utf8"))),
  );
}

const edgesSchema = z.array(z.object({ from: z.string(), rel: z.string(), to: z.string() }));

export async function loadEdges(file: string): Promise<GraphEdge[]> {
  return edgesSchema.parse(JSON.parse(await readFile(file, "utf8")));
}
