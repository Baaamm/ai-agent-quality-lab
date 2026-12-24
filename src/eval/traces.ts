import { z } from "zod";
import { maskPii } from "../agent/guardrails.js";
import type { Env } from "../config/env.js";
import { fnv1a, termOverlap } from "../util/text.js";
import type { GoldenCase } from "./golden.js";
import type { Candidate } from "./review.js";

/** One answered request, reduced to what a golden case needs. */
export interface TraceRecord {
  id: string;
  timestamp: string;
  question: string;
  answer: string;
  status: string;
  /** Explicit user feedback if the application collects it. */
  feedback?: "up" | "down" | undefined;
}

export const traceRecordSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  question: z.string(),
  answer: z.string(),
  status: z.string(),
  feedback: z.enum(["up", "down"]).optional(),
});

const NO_INFO = "I have no information on that.";
const PROBLEM_STATUSES = new Set([
  "max_steps",
  "loop_aborted",
  "tool_failed",
  "invalid_tool_call",
  "error",
]);
const MAX_QUESTION_CHARS = 300;

function reasonFor(record: TraceRecord): { category: string; note: string } | undefined {
  if (record.feedback === "down") {
    return { category: "production-feedback", note: "Thumbs down from a user." };
  }
  if (PROBLEM_STATUSES.has(record.status)) {
    return {
      category: "production-failure",
      note: `Request ended with status '${record.status}'.`,
    };
  }
  if (record.answer.includes(NO_INFO)) {
    return {
      category: "production-unanswered",
      note: "No answer found. Either a knowledge gap (add a document) or an out-of-scope question (keep as 'unanswerable').",
    };
  }
  return undefined;
}

/**
 * Turns problem requests from production into review candidates. Questions are masked for
 * personal data, deduplicated and compared to the existing golden set. The expected answer is
 * never guessed: a human has to write it before the case can be approved.
 */
export function candidatesFromTraces(
  records: readonly TraceRecord[],
  golden: readonly GoldenCase[],
  options: { max?: number } = {},
): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const record of records) {
    const reason = reasonFor(record);
    if (!reason) {
      continue;
    }
    const masked = maskPii(record.question).trim().slice(0, MAX_QUESTION_CHARS);
    const key = masked.toLowerCase();
    if (masked === "" || seen.has(key)) {
      continue;
    }
    if (
      golden.some(
        (goldenCase) =>
          termOverlap(masked, goldenCase.question) >= 0.9 &&
          termOverlap(goldenCase.question, masked) >= 0.9,
      )
    ) {
      continue;
    }
    seen.add(key);
    out.push({
      decision: "pending",
      note: `${reason.note}${masked !== record.question.trim() ? " Personal data was masked, please check." : ""} Trace ${record.id}.`,
      case: {
        id: `prod-${fnv1a(key).toString(16).padStart(8, "0")}`,
        question: masked,
        expectedAnswer: "",
        expectedDocs: [],
        category: reason.category,
        split: "dev",
        source: "production",
        reviewed: false,
      },
    });
    if (out.length >= (options.max ?? 50)) {
      break;
    }
  }
  return out;
}

const traceListSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      timestamp: z.string(),
      input: z.unknown().optional(),
      output: z.unknown().optional(),
    }),
  ),
});

const text = (value: unknown, key: string): string | undefined => {
  if (typeof value === "string") {
    return value;
  }
  if (value && typeof value === "object" && key in value) {
    const field = (value as Record<string, unknown>)[key];
    return typeof field === "string" ? field : undefined;
  }
  return undefined;
};

/**
 * Reads recent `agent.run` traces from the Langfuse public API. Not yet tested against a running
 * Langfuse: the response is parsed defensively and traces without a question are skipped.
 */
export async function fetchTraceRecords(env: Env, limit: number): Promise<TraceRecord[]> {
  if (!env.LANGFUSE_PUBLIC_KEY || !env.LANGFUSE_SECRET_KEY || !env.LANGFUSE_BASE_URL) {
    throw new Error("LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are required");
  }
  const auth = Buffer.from(`${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`).toString(
    "base64",
  );
  const url = new URL(`${env.LANGFUSE_BASE_URL.replace(/\/$/, "")}/api/public/traces`);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("name", "agent.run");
  const res = await fetch(url, {
    headers: { authorization: `Basic ${auth}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`Langfuse returned HTTP ${res.status}`);
  }
  const parsed = traceListSchema.parse(await res.json());
  return parsed.data.flatMap((trace): TraceRecord[] => {
    const question = text(trace.input, "question");
    if (!question) {
      return [];
    }
    return [
      {
        id: trace.id,
        timestamp: trace.timestamp,
        question,
        answer: text(trace.output, "answer") ?? "",
        status: text(trace.output, "status") ?? "unknown",
      },
    ];
  });
}
