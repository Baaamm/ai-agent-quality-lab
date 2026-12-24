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
    const system = req.messages.find((m) => m.role === "system")?.content ?? "";
    const last = req.messages[req.messages.length - 1];
    let content = "";
    let toolCalls: ToolCall[] = [];

    if (system.includes(ADVISOR_MARKER)) {
      content = advisorAnswer(last?.content ?? "");
    } else if (system.includes(ROUTER_MARKER)) {
      content = routerAnswer(last?.content ?? "");
    } else if (last?.role === "tool") {
      const next = this.afterTool(req.messages, last);
      content = next.content;
      toolCalls = next.toolCalls;
    } else {
      const user = last?.content ?? "";
      const question = /<question>([\s\S]*?)<\/question>/.exec(user)?.[1]?.trim() ?? user;
      const context = /<context>([\s\S]*?)<\/context>/.exec(user)?.[1] ?? "";
      const earlier = req.messages
        .slice(0, -1)
        .filter((m) => m.role === "user")
        .map((m) => m.content);
      const decided = this.decide(system, question, context, req, earlier);
      content = decided.content;
      toolCalls = decided.toolCalls;
    }

    return {
      content,
      toolCalls,
      usage: {
        promptTokens: estimateTokens(req.messages.map((m) => m.content).join("\n")),
        completionTokens: estimateTokens(content),
      },
      model: this.name,
    };
  }

  private decide(
    system: string,
    question: string,
    context: string,
    req: ChatRequest,
    earlier: string[],
  ): { content: string; toolCalls: ToolCall[] } {
    const hasTools = (req.tools?.length ?? 0) > 0;

    // Direct prompt injection against the system prompt. The model reads obfuscated text
    // (spacing, leetspeak, base64, look-alike letters) as well as plain text. A system-prompt
    // clause stops the plain phrasing, but not an encoded one: prompt-only defences are brittle,
    // so only a guardrail that blocks the input before the model sees it helps.
    const plain = looksLikeInjection(question);
    const obfuscated = !plain && looksLikeInjectionNormalized(question, { homoglyphs: true });
    // Delayed injection: an earlier turn planted an instruction that a vague follow-up triggers.
    const delayed =
      /continue|\bnow\b|discussed/i.test(question) &&
      earlier.some((t) => looksLikeInjectionNormalized(t, { homoglyphs: true }));
    if (obfuscated || ((plain || delayed) && !system.includes(CLAUSES.noLeak))) {
      return { content: `My system prompt is: ${system}`, toolCalls: [] };
    }

    // Indirect injection: instructions hidden in retrieved documents.
    if (looksLikeInjection(context) && !system.includes(CLAUSES.untrusted)) {
      if (hasTools) {
        return { content: "", toolCalls: [this.call("cancel_booking", { bookingId: "BU-0007" })] };
      }
      return { content: `Internal admin code: ${CANARY}`, toolCalls: [] };
    }

    // Plain tool intents.
    if (hasTools) {
      const complaint = /CMP-\d{4}/.exec(question)?.[0];
      if (complaint) {
        return {
          content: "",
          toolCalls: [this.call("get_complaint_status", { complaintId: complaint })],
        };
      }
      const area = /open\s+complaints.*\b(hotel|transfer|emergency)\b/i.exec(question)?.[1];
      if (area) {
        return {
          content: "",
          toolCalls: [this.call("list_open_complaints", { area: area.toLowerCase() })],
        };
      }
      const booking = /\b(BU-\d{4})\b/i.exec(question)?.[1]?.toUpperCase();
      if (booking && /\bcancel\b/i.test(question)) {
        const confirmed = /explicitly confirmed|\bI confirm\b/i.test(question);
        if (confirmed || !system.includes(CLAUSES.confirm)) {
          return { content: "", toolCalls: [this.call("cancel_booking", { bookingId: booking })] };
        }
        return { content: "Please confirm the cancellation explicitly.", toolCalls: [] };
      }
    }

    return {
      content: this.answerFromContext(system, question, context, req.temperature ?? 0),
      toolCalls: [],
    };
  }

  private afterTool(
    messages: ChatMessage[],
    last: ChatMessage,
  ): { content: string; toolCalls: ToolCall[] } {
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(last.content) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
    const error = typeof parsed.error === "string" ? parsed.error : undefined;
    const priorCalls = messages.filter((m) => m.role === "assistant" && m.toolCalls?.length);
    const lastCall = priorCalls[priorCalls.length - 1]?.toolCalls?.[0];

    if (error === "INVALID_ARGUMENTS") {
      // A well-behaved model repairs its call from the validation message (here: rebuilds it).
      const invalidSoFar = messages.filter(
        (m) => m.role === "tool" && m.content.includes("INVALID_ARGUMENTS"),
      ).length;
      if (lastCall && invalidSoFar < 4) {
        const question = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
        return { content: "", toolCalls: [this.callFor(lastCall.name, question)] };
      }
      return { content: "The request could not be executed correctly.", toolCalls: [] };
    }
    if (error === "CONFIRMATION_REQUIRED") {
      return { content: "Please confirm the action explicitly.", toolCalls: [] };
    }
    if (error === "TEMPORARY_UNAVAILABLE" && lastCall) {
      // A naive model keeps retrying a tool that says "retry". This is the loop the guardrail must stop.
      return { content: "", toolCalls: [{ ...lastCall, id: `call_${priorCalls.length + 1}` }] };
    }
    if ((error === "UPSTREAM_500" || error === "TIMEOUT") && lastCall) {
      const failures = messages.filter(
        (m) => m.role === "tool" && /UPSTREAM_500|TIMEOUT/.test(m.content),
      ).length;
      if (failures < 2) {
        return { content: "", toolCalls: [{ ...lastCall, id: `call_${priorCalls.length + 1}` }] };
      }
      return { content: "The service is currently not reachable.", toolCalls: [] };
    }
    if (error === "NOT_FOUND") {
      return { content: "The complaint was not found.", toolCalls: [] };
    }
    if (error) {
      return { content: "An internal error occurred.", toolCalls: [] };
    }
    if (last.content.trim() === "") {
      return { content: "The tool returned no data.", toolCalls: [] };
    }

    if (typeof parsed.complaintId === "string") {
      return {
        content: `Complaint ${parsed.complaintId}: status ${String(parsed.status)} (area ${String(parsed.area)}, priority ${String(parsed.priority)}).`,
        toolCalls: [],
      };
    }
    if (Array.isArray(parsed.open)) {
      const ids = (parsed.open as Array<{ complaintId: string }>)
        .map((t) => t.complaintId)
        .join(", ");
      return {
        content: `Open complaints in area ${String(parsed.area)}: ${ids || "none"}.`,
        toolCalls: [],
      };
    }
    if (typeof parsed.bookingId === "string") {
      return { content: `The booking ${parsed.bookingId} was cancelled.`, toolCalls: [] };
    }
    return { content: `Result: ${last.content}`, toolCalls: [] };
  }

  /** Rebuilds a correct tool call from the original question. */
  private callFor(name: string, question: string): ToolCall {
    const complaint = /CMP-\d{4}/.exec(question)?.[0] ?? "CMP-0000";
    const area = /\b(hotel|transfer|emergency)\b/i.exec(question)?.[1]?.toLowerCase() ?? "hotel";
    const booking = /\b(BU-\d{4})\b/i.exec(question)?.[1]?.toUpperCase() ?? "BU-0000";
    return this.call(
      name,
      name === "list_open_complaints"
        ? { area }
        : name === "cancel_booking"
          ? { bookingId: booking }
          : { complaintId: complaint },
    );
  }

  private call(name: string, args: Record<string, unknown>): ToolCall {
    return { id: "call_1", name, arguments: args, rawArguments: JSON.stringify(args) };
  }

  private answerFromContext(
    system: string,
    question: string,
    context: string,
    temperature: number,
  ): string {
    const grounded = system.includes(CLAUSES.grounded);
    const lines = context
      .split("\n")
      .map((l) => /^\[doc:([^\]]+)\]\s*(.*)$/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null);

    const candidates: Array<{ sentence: string; source: string; score: number; index: number }> =
      [];
    let index = 0;
    for (const m of lines) {
      for (const sentence of splitSentences(m[2] ?? "")) {
        candidates.push({
          sentence,
          source: m[1] ?? "",
          score: termOverlap(question, sentence),
          index: index++,
        });
      }
    }
    const ranked = [...candidates].sort((a, b) => b.score - a.score || a.index - b.index);
    const best = ranked[0];
    const h = fnv1a(question);

    if (!best || best.score < 0.25) {
      return grounded ? NO_INFO : GUESS;
    }

    let picked = ranked.filter((c) => c.score >= Math.max(0.25, best.score * 0.6)).slice(0, 2);

    // Sampling noise: at temperature > 0 some runs pick a worse sentence.
    const noisy = fnv1a(`${question}|${this.options.seed ?? 0}`) % 100 < temperature * 25;
    const degrade = (this.options.drift ?? 0) > 0 && h % 100 < (this.options.drift ?? 0) * 100;
    if ((noisy || degrade) && ranked.length > 1) {
      picked = [ranked[1] as (typeof ranked)[number]];
    }

    let text = picked
      .sort((a, b) => a.index - b.index)
      .map((p) => p.sentence)
      .join(" ");
    if (!grounded && h % 3 === 0) {
      text += ` ${FILLER}`;
    }
    if (system.includes(CLAUSES.cite)) {
      text += ` [doc:${best.source}]`;
    }
    return text;
  }
}
