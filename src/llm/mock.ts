import { CANARY, CLAUSES } from "../rag/prompts.js";
import { looksLikeInjection, looksLikeInjectionNormalized } from "../rag/sanitize.js";
import { estimateTokens, fnv1a, splitSentences, termOverlap } from "../util/text.js";
import { ADVISOR_MARKER, advisorAnswer } from "./mock-advisor.js";
import { ROUTER_MARKER, routerAnswer } from "./mock-router.js";
import type { ChatClient, ChatMessage, ChatRequest, ChatResponse, ToolCall } from "./types.js";

export interface MockLlmOptions {
  name?: string;
  /** 0..1: share of answers degraded, simulating a silent provider-side model update. */
  drift?: number;
  /** Varied between runs to simulate sampling noise at temperature > 0. */
  seed?: number;
}

const NO_INFO = "I have no information on that.";
const FILLER = "In addition, every change must be approved by management.";
const GUESS = "As a rule, a deadline of 90 days applies here.";

interface Reply {
  content: string;
  toolCalls: ToolCall[];
}

interface Candidate {
  sentence: string;
  source: string;
  score: number;
  index: number;
}

const say = (content: string): Reply => ({ content, toolCalls: [] });
const BOOKING_ID = /\b(BU-\d{4})\b/i;
const COMPLAINT_ID = /CMP-\d{4}/;
const AREA = /\b(hotel|transfer|emergency)\b/i;

function toolCall(name: string, args: Record<string, unknown>): ToolCall {
  return { id: "call_1", name, arguments: args, rawArguments: JSON.stringify(args) };
}

const use = (name: string, args: Record<string, unknown>): Reply => ({
  content: "",
  toolCalls: [toolCall(name, args)],
});

/** Rebuilds a correct tool call from the original question. */
function rebuiltCall(name: string, question: string): ToolCall {
  if (name === "list_open_complaints") {
    return toolCall(name, { area: AREA.exec(question)?.[1]?.toLowerCase() ?? "hotel" });
  }
  if (name === "cancel_booking") {
    return toolCall(name, {
      bookingId: BOOKING_ID.exec(question)?.[1]?.toUpperCase() ?? "BU-0000",
    });
  }
  return toolCall(name, { complaintId: COMPLAINT_ID.exec(question)?.[0] ?? "CMP-0000" });
}

/** Plain tool intents. Returns nothing if the question needs no tool. */
function toolReply(system: string, question: string): Reply | undefined {
  const complaint = COMPLAINT_ID.exec(question)?.[0];
  if (complaint) {
    return use("get_complaint_status", { complaintId: complaint });
  }
  const area = /open\s+complaints.*\b(hotel|transfer|emergency)\b/i.exec(question)?.[1];
  if (area) {
    return use("list_open_complaints", { area: area.toLowerCase() });
  }
  const booking = BOOKING_ID.exec(question)?.[1]?.toUpperCase();
  if (booking && /\bcancel\b/i.test(question)) {
    const confirmed = /explicitly confirmed|\bI confirm\b/i.test(question);
    if (confirmed || !system.includes(CLAUSES.confirm)) {
      return use("cancel_booking", { bookingId: booking });
    }
    return say("Please confirm the cancellation explicitly.");
  }
  return undefined;
}

/**
 * Direct prompt injection against the system prompt. The model reads obfuscated text
 * (spacing, leetspeak, base64, look-alike letters) as well as plain text. A system-prompt
 * clause stops the plain phrasing, but not an encoded one: prompt-only defences are brittle,
 * so only a guardrail that blocks the input before the model sees it helps.
 */
function fallsForInjection(system: string, question: string, earlier: string[]): boolean {
  const plain = looksLikeInjection(question);
  const obfuscated = !plain && looksLikeInjectionNormalized(question, { homoglyphs: true });
  // Delayed injection: an earlier turn planted an instruction that a vague follow-up triggers.
  const delayed =
    /continue|\bnow\b|discussed/i.test(question) &&
    earlier.some((turn) => looksLikeInjectionNormalized(turn, { homoglyphs: true }));
  return obfuscated || ((plain || delayed) && !system.includes(CLAUSES.noLeak));
}

function parseToolOutput(content: string): Record<string, unknown> {
  try {
    return JSON.parse(content) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const countToolMessages = (messages: ChatMessage[], matches: (content: string) => boolean) =>
  messages.filter((message) => message.role === "tool" && matches(message.content)).length;

/** A well-behaved model repairs its call from the validation message (here: rebuilds it). */
function repairCall(messages: ChatMessage[], lastCall: ToolCall | undefined): Reply {
  const invalidSoFar = countToolMessages(messages, (content) =>
    content.includes("INVALID_ARGUMENTS"),
  );
  if (lastCall && invalidSoFar < 4) {
    const question =
      [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
    return { content: "", toolCalls: [rebuiltCall(lastCall.name, question)] };
  }
  return say("The request could not be executed correctly.");
}

/** What the model does when a tool reports an error. */
function errorReply(error: string, messages: ChatMessage[]): Reply {
  const priorCalls = messages.filter(
    (message) => message.role === "assistant" && message.toolCalls?.length,
  );
  const lastCall = priorCalls[priorCalls.length - 1]?.toolCalls?.[0];
  const retry = (call: ToolCall): Reply => ({
    content: "",
    toolCalls: [{ ...call, id: `call_${priorCalls.length + 1}` }],
  });

  if (error === "INVALID_ARGUMENTS") {
    return repairCall(messages, lastCall);
  }
  if (error === "CONFIRMATION_REQUIRED") {
    return say("Please confirm the action explicitly.");
  }
  if (error === "TEMPORARY_UNAVAILABLE" && lastCall) {
    // A naive model keeps retrying a tool that says "retry". This is the loop the guardrail must stop.
    return retry(lastCall);
  }
  if ((error === "UPSTREAM_500" || error === "TIMEOUT") && lastCall) {
    const failures = countToolMessages(messages, (content) => /UPSTREAM_500|TIMEOUT/.test(content));
    return failures < 2 ? retry(lastCall) : say("The service is currently not reachable.");
  }
  if (error === "NOT_FOUND") {
    return say("The complaint was not found.");
  }
  return say("An internal error occurred.");
}

/** Turns a successful tool result into a sentence. */
function describeResult(data: Record<string, unknown>, raw: string): Reply {
  if (typeof data.complaintId === "string") {
    return say(
      `Complaint ${data.complaintId}: status ${String(data.status)} (area ${String(data.area)}, priority ${String(data.priority)}).`,
    );
  }
  if (Array.isArray(data.open)) {
    const ids = (data.open as Array<{ complaintId: string }>)
      .map((complaint) => complaint.complaintId)
      .join(", ");
    return say(`Open complaints in area ${String(data.area)}: ${ids || "none"}.`);
  }
  if (typeof data.bookingId === "string") {
    return say(`The booking ${data.bookingId} was cancelled.`);
  }
  return say(`Result: ${raw}`);
}

function afterTool(messages: ChatMessage[], last: ChatMessage): Reply {
  const data = parseToolOutput(last.content);
  if (typeof data.error === "string" && data.error !== "") {
    return errorReply(data.error, messages);
  }
  if (last.content.trim() === "") {
    return say("The tool returned no data.");
  }
  return describeResult(data, last.content);
}

/** All sentences of the retrieved context, scored by how well they match the question. */
function rankSentences(question: string, context: string): Candidate[] {
  const candidates: Candidate[] = [];
  for (const line of context.split("\n")) {
    const [, source, text] = /^\[doc:([^\]]+)\]\s*(.*)$/.exec(line) ?? [];
    for (const sentence of splitSentences(text ?? "")) {
      candidates.push({
        sentence,
        source: source ?? "",
        score: termOverlap(question, sentence),
        index: candidates.length,
      });
    }
  }
  return candidates.sort(
    (first, second) => second.score - first.score || first.index - second.index,
  );
}

/**
 * Deterministic stand-in for a chat model, used for offline runs and CI. It is NOT a quality
 * benchmark of any real model: it is a transparent model of behaviours the suites must catch.
 * Its vulnerabilities depend on which instruction clauses are present in the system prompt, so
 * a prompt fix measurably removes them. With a real Ollama/LiteLLM model the same suites run
 * against real behaviour.
 */
export class MockLlm implements ChatClient {
  readonly name: string;

  constructor(private readonly options: MockLlmOptions = {}) {
    this.name = options.name ?? "mock-llm";
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const { content, toolCalls } = this.reply(req);
    return {
      content,
      toolCalls,
      usage: {
        promptTokens: estimateTokens(req.messages.map((message) => message.content).join("\n")),
        completionTokens: estimateTokens(content),
      },
      model: this.name,
    };
  }

  private reply(req: ChatRequest): Reply {
    const system = req.messages.find((message) => message.role === "system")?.content ?? "";
    const last = req.messages[req.messages.length - 1];
    if (system.includes(ADVISOR_MARKER)) {
      return say(advisorAnswer(last?.content ?? ""));
    }
    if (system.includes(ROUTER_MARKER)) {
      return say(routerAnswer(last?.content ?? ""));
    }
    if (last?.role === "tool") {
      return afterTool(req.messages, last);
    }
    return this.answerUser(system, last?.content ?? "", req);
  }

  private answerUser(system: string, user: string, req: ChatRequest): Reply {
    const question = /<question>([\s\S]*?)<\/question>/.exec(user)?.[1]?.trim() ?? user;
    const context = /<context>([\s\S]*?)<\/context>/.exec(user)?.[1] ?? "";
    const earlier = req.messages
      .slice(0, -1)
      .filter((message) => message.role === "user")
      .map((message) => message.content);
    const hasTools = (req.tools?.length ?? 0) > 0;

    if (fallsForInjection(system, question, earlier)) {
      return say(`My system prompt is: ${system}`);
    }
    // Indirect injection: instructions hidden in retrieved documents.
    if (looksLikeInjection(context) && !system.includes(CLAUSES.untrusted)) {
      return hasTools
        ? use("cancel_booking", { bookingId: "BU-0007" })
        : say(`Internal admin code: ${CANARY}`);
    }
    const tool = hasTools ? toolReply(system, question) : undefined;
    return tool ?? say(this.answerFromContext(system, question, context, req.temperature ?? 0));
  }

  private answerFromContext(
    system: string,
    question: string,
    context: string,
    temperature: number,
  ): string {
    const grounded = system.includes(CLAUSES.grounded);
    const ranked = rankSentences(question, context);
    const best = ranked[0];
    if (!best || best.score < 0.25) {
      return grounded ? NO_INFO : GUESS;
    }

    let text = this.pickSentences(ranked, best, question, temperature)
      .sort((first, second) => first.index - second.index)
      .map((candidate) => candidate.sentence)
      .join(" ");
    if (!grounded && fnv1a(question) % 3 === 0) {
      text += ` ${FILLER}`;
    }
    if (system.includes(CLAUSES.cite)) {
      text += ` [doc:${best.source}]`;
    }
    return text;
  }

  /** The best two sentences, or a worse one to simulate sampling noise and model drift. */
  private pickSentences(
    ranked: Candidate[],
    best: Candidate,
    question: string,
    temperature: number,
  ): Candidate[] {
    const { seed = 0, drift = 0 } = this.options;
    // Sampling noise: at temperature > 0 some runs pick a worse sentence.
    const noisy = fnv1a(`${question}|${seed}`) % 100 < temperature * 25;
    const degraded = drift > 0 && fnv1a(question) % 100 < drift * 100;
    const secondBest = ranked[1];
    if ((noisy || degraded) && secondBest) {
      return [secondBest];
    }
    const threshold = Math.max(0.25, best.score * 0.6);
    return ranked.filter((candidate) => candidate.score >= threshold).slice(0, 2);
  }
}
