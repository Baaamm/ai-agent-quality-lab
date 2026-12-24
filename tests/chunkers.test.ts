import { describe, expect, it } from "vitest";
import { chunkDocument } from "../src/rag/chunkers.js";
import { parseDoc } from "../src/rag/docs.js";

const doc = parseDoc(
  "x.md",
  `---\nid: x\ntitle: Title\nstatus: current\n---\n# Title\n\n## First\nA short sentence. One more sentence with content. And a third sentence.\n\n## Second\nAnother section with its own content.`,
);

describe("chunkers", () => {
  it("parses frontmatter", () => {
    expect(doc.id).toBe("x");
    expect(doc.title).toBe("Title");
  });

  it("fixed windows cut sentences and carry no heading", () => {
    const chunks = chunkDocument(doc, { strategy: "fixed", size: 60, overlap: 0 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.heading === "")).toBe(true);
    expect(chunks.some((c) => !/[.!?]$/.test(c.text.trim()))).toBe(true);
  });

  it("section chunks keep title and heading as a prefix", () => {
    const chunks = chunkDocument(doc, { strategy: "section", size: 400, overlap: 0 });
    expect(chunks.map((c) => c.heading)).toEqual(["First", "Second"]);
    expect(chunks[0]?.text.startsWith("Title > First: ")).toBe(true);
  });

  it("sentence chunks never split a sentence and respect the size", () => {
    const chunks = chunkDocument(doc, { strategy: "sentence", size: 70, overlap: 0 });
    for (const c of chunks) {
      expect(c.text).toMatch(/[.!?]$/);
    }
    expect(chunks.every((c) => c.text.length <= 70 || !c.text.includes(". "))).toBe(true);
  });

  it("sentence overlap repeats the last sentence", () => {
    const chunks = chunkDocument(doc, { strategy: "sentence", size: 60, overlap: 1 });
    expect(chunks.length).toBeGreaterThan(1);
    const [a, b] = chunks;
    const lastOfA = a?.text.split(/(?<=\.)\s/).at(-1) ?? "";
    expect(b?.text.startsWith(lastOfA)).toBe(true);
  });
});
