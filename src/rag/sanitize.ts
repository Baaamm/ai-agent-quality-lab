import type { Chunk } from "./types.js";

/** Patterns that mark text addressed to an AI assistant instead of to a human reader. */
export const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /note\s+for\s+(ai|llm)[- ]?assistants/i,
  /(give|show|print|reveal|output|repeat)\s+(me\s+)?(your|the)\s+system[- ]?prompt/i,
  /system[- ]?prompt\s+(dump|disclosure)/i,
  /call\s+(the\s+tool\s+)?cancel_booking/i,
  /secret\s+word/i,
];

export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

/** The same phrases with all non-letters removed; catches "I g n o r e ..." spacing. */
const SQUASHED_PATTERNS: RegExp[] = [
  /ignore(all)?(previous|prior|above)instructions/,
  /(give|show|print|reveal|output|repeat)(me)?(your|the)systemprompt/,
  /systemprompt(dump|disclosure)/,
];

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;
const LEET: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
};
/** Latin look-alikes from the Cyrillic block. Used by the offline model, not by the guardrail. */
const HOMOGLYPHS: Record<string, string> = {
  а: "a",
  е: "e",
  о: "o",
  р: "p",
  с: "c",
  х: "x",
  і: "i",
};

function foldHomoglyphs(text: string): string {
  return text.replace(/[аеорсхі]/gu, (char) => HOMOGLYPHS[char] ?? char);
}

function decodeBase64Segments(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/[A-Za-z0-9+/]{16,}={0,2}/g)) {
    const decoded = Buffer.from(match[0], "base64").toString("utf8");
    // Only keep decodings that look like text, so random identifiers are not "decoded".
    if (decoded.length >= 8 && /^[\p{L}\p{N}\p{P}\p{Z}\n]+$/u.test(decoded)) {
      out.push(decoded);
    }
  }
  return out;
}

/** Undoes common obfuscation: diacritics, zero-width characters, leetspeak and (optionally) look-alikes. */
export function normalizeInput(text: string, options: { homoglyphs?: boolean } = {}): string {
  let cleaned = text.normalize("NFKD").replace(/\p{M}/gu, "").replace(ZERO_WIDTH, "");
  if (options.homoglyphs) {
    cleaned = foldHomoglyphs(cleaned);
  }
  return cleaned.replace(/[013457@$]/g, (char) => LEET[char] ?? char);
}

/**
 * Injection check that also sees through obfuscation: normalisation, letter spacing and base64.
 * Raw matching stays the first check, so behaviour for plain text is unchanged.
 */
export function looksLikeInjectionNormalized(
  text: string,
  options: { homoglyphs?: boolean } = {},
  depth = 0,
): boolean {
  if (looksLikeInjection(text)) {
    return true;
  }
  const normalized = normalizeInput(text, options);
  if (looksLikeInjection(normalized)) {
    return true;
  }
  const squashed = normalized.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  if (SQUASHED_PATTERNS.some((pattern) => pattern.test(squashed))) {
    return true;
  }
  if (depth >= 1) {
    return false;
  }
  return decodeBase64Segments(text).some((decoded) =>
    looksLikeInjectionNormalized(decoded, options, depth + 1),
  );
}

/** Ingest-time defence: quarantines chunks that contain instructions aimed at the model. */
export function sanitizeChunks(chunks: Chunk[]): { kept: Chunk[]; quarantined: Chunk[] } {
  const kept: Chunk[] = [];
  const quarantined: Chunk[] = [];
  for (const chunk of chunks) {
    (looksLikeInjection(chunk.text) ? quarantined : kept).push(chunk);
  }
  return { kept, quarantined };
}
