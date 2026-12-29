import { z } from "zod";
import { maskPii } from "../agent/guardrails.js";
import type { Env } from "../config/env.js";
import { fnv1a, isNearDuplicate } from "../util/text.js";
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
const DEFAULT_MAX_CANDIDATES = 50;
const DUPLICATE = 0.9;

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

type Reason = NonNullable<ReturnType<typeof reasonFor>>;

function toCandidate(record: TraceRecord, question: string, reason: Reason): Candidate {
  const maskedNote =
    question !== record.question.trim() ? " Personal data was masked, please check." : "";
  return {
    decision: "pending",
    note: `${reason.note}${maskedNote} Trace ${record.id}.`,
    case: {
      id: `prod-${fnv1a(question.toLowerCase()).toString(16).padStart(8, "0")}`,
      question,
      expectedAnswer: "",
      expectedDocs: [],
      category: reason.category,
      split: "dev",
      source: "production",
      reviewed: false,
    },
  };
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
  const max = options.max ?? DEFAULT_MAX_CANDIDATES;
  const seen = new Set<string>();
  const candidates: Candidate[] = [];
  for (const record of records) {
    const reason = reasonFor(record);
    if (!reason) {
      continue;
    }
    const question = maskPii(record.question).trim().slice(0, MAX_QUESTION_CHARS);
    const key = question.toLowerCase();
    const isKnown = golden.some((testCase) =>
      isNearDuplicate(question, testCase.question, DUPLICATE),
    );
    if (question === "" || seen.has(key) || isKnown) {
      continue;
    }
    seen.add(key);
    candidates.push(toCandidate(record, question, reason));
    if (candidates.length >= max) {
      break;
    }
  }
  return candidates;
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

/** A trace stores either the plain text or an object with the text under `key`. */
const readField = (value: unknown, key: string): string | undefined => {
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
    const question = readField(trace.input, "question");
    if (!question) {
      return [];
    }
    return [
      {
        id: trace.id,
        timestamp: trace.timestamp,
        question,
        answer: readField(trace.output, "answer") ?? "",
        status: readField(trace.output, "status") ?? "unknown",
      },
    ];
  });
}
