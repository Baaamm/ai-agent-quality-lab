import type { SystemConfig } from "../config/system-config.js";
import { splitSentences } from "../util/text.js";
import type { Chunk, Doc } from "./types.js";

type ChunkingConfig = SystemConfig["chunking"];

function toChunk(doc: Doc, ordinal: number, heading: string, text: string): Chunk {
  return {
    id: `${doc.id}#${ordinal}`,
    docId: doc.id,
    ordinal,
    heading,
    text,
    status: doc.status,
  };
}

/** Naive baseline: fixed character windows. Cuts sentences and loses headings on purpose. */
function fixed(doc: Doc, cfg: ChunkingConfig): Chunk[] {
  const step = Math.max(1, cfg.size - cfg.overlap);
  const flat = doc.text.replace(/\s+/g, " ").trim();
  const chunks: Chunk[] = [];
  for (let start = 0; start < flat.length; start += step) {
    chunks.push(toChunk(doc, chunks.length, "", flat.slice(start, start + cfg.size)));
    if (start + cfg.size >= flat.length) {
      break;
    }
  }
  return chunks;
}

/** Packs whole sentences into chunks of at most `size` characters with sentence overlap. */
function packSentences(sentences: string[], size: number, overlap: number): string[] {
  const packed: string[] = [];
  let current: string[] = [];
  let length = 0;
  for (const sentence of sentences) {
    if (length + sentence.length + 1 > size && current.length > 0) {
      packed.push(current.join(" "));
      current = overlap > 0 ? current.slice(-overlap) : [];
      length = current.reduce((total, kept) => total + kept.length + 1, 0);
    }
    current.push(sentence);
    length += sentence.length + 1;
  }
  if (current.length > 0) {
    packed.push(current.join(" "));
  }
  return packed;
}

/** Plain text without markdown markers. A heading becomes a short sentence of its own. */
function plainText(doc: Doc): string {
  return doc.text
    .split("\n")
    .map((line) => {
      const heading = /^#{1,6}\s+(.*)$/.exec(line);
      return heading ? `${(heading[1] ?? "").trim()}.` : line;
    })
    .join("\n");
}

function sentenceChunks(doc: Doc, cfg: ChunkingConfig): Chunk[] {
  return packSentences(splitSentences(plainText(doc)), cfg.size, cfg.overlap).map((text, index) =>
    toChunk(doc, index, "", text),
  );
}

export interface Section {
  heading: string;
  body: string;
}

/** Splits a document at markdown headings. Text before the first `##` has an empty heading. */
export function splitSections(doc: Doc): Section[] {
  const sections: Section[] = [];
  let heading = "";
  let buffer: string[] = [];
  const flush = () => {
    const body = buffer.join("\n").trim();
    if (body.length > 0) {
      sections.push({ heading, body });
    }
    buffer = [];
  };
  for (const line of doc.text.split("\n")) {
    const match = /^#{2,6}\s+(.*)$/.exec(line);
    if (match) {
      flush();
      heading = match[1]?.trim() ?? "";
    } else if (!/^#\s+/.test(line)) {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

/** Prefixes each chunk with "Title > Heading" so the section context survives chunking. */
function sectionChunks(doc: Doc, cfg: ChunkingConfig): Chunk[] {
  const chunks: Chunk[] = [];
  for (const section of splitSections(doc)) {
    const prefix = `${doc.title}${section.heading ? ` > ${section.heading}` : ""}: `;
    const room = Math.max(60, cfg.size - prefix.length);
    for (const piece of packSentences(splitSentences(section.body), room, cfg.overlap)) {
      chunks.push(toChunk(doc, chunks.length, section.heading, prefix + piece));
    }
  }
  return chunks;
}

export function chunkDocument(doc: Doc, cfg: ChunkingConfig): Chunk[] {
  switch (cfg.strategy) {
    case "fixed":
      return fixed(doc, cfg);
    case "sentence":
      return sentenceChunks(doc, cfg);
    case "section":
      return sectionChunks(doc, cfg);
  }
}

export function chunkCorpus(docs: Doc[], cfg: ChunkingConfig): Chunk[] {
  return docs.flatMap((doc) => chunkDocument(doc, cfg));
}
