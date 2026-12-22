import { describe, expect, it } from "vitest";
import { chunkDocument } from "../src/rag/chunkers.js";
import { parseDoc } from "../src/rag/docs.js";

const doc = parseDoc(
  "x.md",
  `---\nid: x\ntitle: Titel\nstatus: current\n---\n# Titel\n\n## Erster\nEin kurzer Satz. Noch ein Satz mit Inhalt. Und ein dritter Satz.\n\n## Zweiter\nAnderer Abschnitt mit eigenem Inhalt.`,
);

describe("chunkers", () => {
  it("parses frontmatter", () => {
    expect(doc.id).toBe("x");
    expect(doc.title).toBe("Titel");
  });

  it("fixed windows cut sentences and carry no heading", () => {
    const chunks = chunkDocument(doc, { strategy: "fixed", size: 60, overlap: 0 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.heading === "")).toBe(true);
    expect(chunks.some((c) => !/[.!?]$/.test(c.text.trim()))).toBe(true);
  });

  it("section chunks keep title and heading as a prefix", () => {
    const chunks = chunkDocument(doc, { strategy: "section", size: 400, overlap: 0 });
    expect(chunks.map((c) => c.heading)).toEqual(["Erster", "Zweiter"]);
    expect(chunks[0]?.text.startsWith("Titel > Erster: ")).toBe(true);
  });

  it("sentence chunks never split a sentence and respect the size", () => {
    const chunks = chunkDocument(doc, { strategy: "sentence", size: 70, overlap: 0 });
    for (const c of chunks) expect(c.text).toMatch(/[.!?]$/);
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
