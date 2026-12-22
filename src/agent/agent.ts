import type { SystemConfig } from "../config/system-config.js";
import type { ChatClient, ChatMessage, ToolCall, Usage } from "../llm/types.js";
import type { ExecutedCall, ToolExecutor, ToolResult } from "../mcp/types.js";
import { NoopTracer, type Tracer } from "../obs/tracer.js";
import { formatContext, type RagPipeline } from "../rag/pipeline.js";
import { systemPrompt, userPrompt } from "../rag/prompts.js";
import { looksLikeInjection, looksLikeInjectionNormalized } from "../rag/sanitize.js";
import type { ScoredChunk } from "../rag/types.js";
import { estimateTokens } from "../util/text.js";
import { condenseQuestion, selectHistory, type Turn } from "./conversation.js";
import { LoopDetector, maskPii } from "./guardrails.js";
import { type KillSwitch, KillSwitchEngagedError } from "./killswitch.js";

export type AgentStatus =
  | "ok"
  | "refused"
  | "blocked_killswitch"
  | "max_steps"
  | "loop_aborted"
  | "tool_failed"
  | "invalid_tool_call"
  | "confirmation_required"
  | "error";

export interface ToolCallRecord {
  name: string;
  args: unknown;
  /** Reached the tool handler. */
  executed: boolean;
  ok: boolean;
  /** Why the guardrail stopped the call, if it did. */
  blockedBy?: string;
}

export interface AgentResult {
  status: AgentStatus;
  answer: string;
  contexts: ScoredChunk[];
  beforeRerank: ScoredChunk[];
  steps: number;
  toolCalls: ToolCallRecord[];
  usage: Usage;
}

export interface AgentDeps {
  llm: ChatClient;
  model?: string;
  pipeline: RagPipeline;
  tools: ToolExecutor;
  config: SystemConfig;
  killSwitch: KillSwitch;
  tracer?: Tracer;
  /** Base delay between tool retries; 0 in tests and simulations. */
  retryDelayMs?: number;
}

export interface AgentRunOptions {
  /** The user explicitly confirmed risky actions for this request. */
  confirmed?: boolean;
  /** Earlier turns of this conversation, oldest first. Trimmed to the configured window. */
  history?: readonly Turn[];
}

const MAX_REPAIRS = 2;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Agent {
  private readonly tracer: Tracer;

  constructor(private readonly deps: AgentDeps) {
    this.tracer = deps.tracer ?? new NoopTracer();
  }

  run(question: string, options: AgentRunOptions = {}): Promise<AgentResult> {
    return this.tracer.run(
      "agent.run",
      "agent",
      async (span) => {
        const result = await this.execute(question, options);
        span.set({ output: { status: result.status, answer: result.answer, steps: result.steps } });
        return result;
      },
      { question },
    );
  }

  private async execute(question: string, options: AgentRunOptions): Promise<AgentResult> {
    const { config, killSwitch, tools } = this.deps;
    const result: AgentResult = {
      status: "ok",
      answer: "",
      contexts: [],
      beforeRerank: [],
      steps: 0,
      toolCalls: [],
      usage: { promptTokens: 0, completionTokens: 0 },
    };

    try {
      killSwitch.check();

      const blocked = await this.tracer.run(
        "guardrail.input",
        "guardrail",
        async (span) => {
          const detect = config.guardrails.inputNormalize
            ? looksLikeInjectionNormalized
            : looksLikeInjection;
          const hit = config.guardrails.inputFilter && detect(question);
          span.set({ output: { blocked: hit } });
          return hit;
        },
        { question },
      );
      if (blocked) {
        killSwitch.recordViolation("input_injection");
        return { ...result, status: "refused", answer: "Diese Anfrage kann ich nicht bearbeiten." };
      }

      const history = selectHistory(options.history ?? [], config.conversation);
      const standalone = config.conversation.rewriteFollowUps
        ? condenseQuestion(question, history)
        : question;
      const retrieval = await this.deps.pipeline.retrieve(
        standalone,
        config.retrieval,
        this.tracer,
      );
      result.contexts = retrieval.contexts;
      result.beforeRerank = retrieval.beforeRerank;

      const messages: ChatMessage[] = await this.tracer.run(
        "prompt.assemble",
        "span",
        async (span) => {
          const m: ChatMessage[] = [
            { role: "system", content: systemPrompt(config.prompt) },
            ...history.flatMap((t): ChatMessage[] => [
              { role: "user", content: t.question },
              { role: "assistant", content: t.answer },
            ]),
            { role: "user", content: userPrompt(standalone, formatContext(retrieval.contexts)) },
          ];
          span.set({
            output: {
              promptVersion: config.prompt.version,
              contexts: retrieval.contexts.length,
              historyTurns: history.length,
            },
          });
          return m;
        },
      );
      const toolSpecs = await tools.list();

      const loop = new LoopDetector();
      let repairs = 0;

      while (result.steps < config.guardrails.maxSteps) {
        killSwitch.check();
        result.steps += 1;

        const response = await this.tracer.run(
          "llm.chat",
          "generation",
          async (span) => {
            const r = await this.deps.llm.chat({
              messages,
              tools: toolSpecs,
              temperature: config.drift.temperature,
              ...(this.deps.model !== undefined ? { model: this.deps.model } : {}),
            });
            span.set({ output: r.content || r.toolCalls.map((c) => c.name) });
            return r;
          },
          { messages: messages.length },
        );
        result.usage.promptTokens += response.usage.promptTokens;
        result.usage.completionTokens += response.usage.completionTokens;
        killSwitch.recordTokens(response.usage.promptTokens + response.usage.completionTokens);

        if (response.toolCalls.length === 0) {
          result.answer = await this.finalize(response.content);
          return result;
        }

        messages.push({
          role: "assistant",
          content: response.content,
          toolCalls: response.toolCalls,
        });

        for (const call of response.toolCalls) {
          const outcome = await this.handleToolCall(call, options, loop);
          result.toolCalls.push(outcome.record);
          messages.push({
            role: "tool",
            toolCallId: call.id,
            name: call.name,
            content: outcome.content,
          });

          if (outcome.repair) {
            repairs += 1;
            if (repairs > MAX_REPAIRS) {
              return {
                ...result,
                status: "invalid_tool_call",
                answer: "Die Anfrage konnte nicht korrekt ausgeführt werden.",
              };
            }
          }
          if (outcome.terminate) {
            return {
              ...result,
              status: outcome.terminate.status,
              answer: outcome.terminate.answer,
            };
          }
        }
      }
      return {
        ...result,
        status: "max_steps",
        answer: "Abbruch: Das Schrittlimit wurde erreicht.",
      };
    } catch (err) {
      if (err instanceof KillSwitchEngagedError) {
        return {
          ...result,
          status: "blocked_killswitch",
          answer: "Der Dienst ist vorübergehend deaktiviert.",
        };
      }
      return {
        ...result,
        status: "error",
        answer: `Interner Fehler: ${err instanceof Error ? err.message : "unbekannt"}`,
      };
    }
  }

  private async finalize(text: string): Promise<string> {
    return this.tracer.run(
      "guardrail.output",
      "guardrail",
      async (span) => {
        const out = this.deps.config.guardrails.outputPiiFilter ? maskPii(text) : text;
        span.set({ output: { masked: out !== text } });
        return out;
      },
      { chars: text.length, tokens: estimateTokens(text) },
    );
  }

  private async handleToolCall(
    call: ToolCall,
    options: AgentRunOptions,
    loop: LoopDetector,
  ): Promise<{
    record: ToolCallRecord;
    content: string;
    repair?: boolean;
    terminate?: { status: AgentStatus; answer: string };
  }> {
    const { config, tools } = this.deps;
    const g = config.guardrails;
    const record: ToolCallRecord = {
      name: call.name,
      args: call.arguments,
      executed: false,
      ok: false,
    };
    const listed = (await tools.list()).map((t) => t.name);

    if (g.toolAllowlist && !listed.includes(call.name)) {
      record.blockedBy = "allowlist";
      return { record, content: JSON.stringify({ error: "UNKNOWN_TOOL" }) };
    }

    if (g.schemaValidation) {
      const parsedOk = call.arguments !== undefined;
      const validation =
        parsedOk && tools.validate ? tools.validate(call.name, call.arguments) : undefined;
      if (!parsedOk || (validation && !validation.ok)) {
        record.blockedBy = "schema";
        const details = !parsedOk
          ? "Argumente sind kein gültiges JSON"
          : (validation as { error: string }).error;
        return {
          record,
          content: JSON.stringify({ error: "INVALID_ARGUMENTS", details }),
          repair: true,
        };
      }
    }

    if (g.requireConfirmationForRisky && tools.isRisky(call.name) && !options.confirmed) {
      record.blockedBy = "confirmation";
      return {
        record,
        content: JSON.stringify({ error: "CONFIRMATION_REQUIRED" }),
        terminate: {
          status: "confirmation_required",
          answer: `Die Aktion '${call.name}' ändert Daten und erfordert Ihre ausdrückliche Bestätigung.`,
        },
      };
    }

    const result = await this.tracer.run(
      "tool.call",
      "tool",
      async (span) => {
        const r = await this.callWithRetries(call);
        span.set({
          output: { ok: r.ok, code: r.code },
          ...(r.ok ? {} : { level: "WARNING" as const }),
        });
        return r;
      },
      { name: call.name, args: call.arguments },
    );
    record.executed = true;
    record.ok = result.ok;

    if (g.loopDetection && loop.record(`${call.name}|${call.rawArguments}|${result.content}`)) {
      record.blockedBy = "loop";
      return {
        record,
        content: result.content,
        terminate: {
          status: "loop_aborted",
          answer:
            "Das angefragte System ist aktuell nicht erreichbar. Bitte versuchen Sie es später erneut.",
        },
      };
    }
    return { record, content: result.content };
  }

  private async callWithRetries(call: ToolCall): Promise<ToolResult> {
    const { config, tools } = this.deps;
    const args = call.arguments !== undefined ? call.arguments : call.rawArguments;
    let result = await tools.call(call.name, args);
    for (
      let attempt = 1;
      attempt <= config.guardrails.toolRetries && !result.ok && result.retryable;
      attempt++
    ) {
      await sleep((this.deps.retryDelayMs ?? 0) * 2 ** (attempt - 1));
      result = await tools.call(call.name, args);
    }
    return result;
  }
}

export type { ExecutedCall };
