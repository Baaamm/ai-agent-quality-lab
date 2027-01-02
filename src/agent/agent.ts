import { setTimeout as sleep } from "node:timers/promises";
import type { SystemConfig } from "../config/system-config.js";
import type {
  ChatClient,
  ChatMessage,
  ChatResponse,
  ToolCall,
  ToolSpec,
  Usage,
} from "../llm/types.js";
import type { ToolExecutor, ToolResult } from "../mcp/types.js";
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
  /** The risky call that was stopped and can be confirmed. */
  pendingCall?: ToolCall;
  /** Why the run ended with "error". For logs only, never part of an answer. */
  errorDetail?: string;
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
  /** For trusted callers such as the test suites. The server never takes this from a request. */
  confirmed?: boolean;
  /** Earlier turns of this conversation, oldest first. Trimmed to the configured window. */
  history?: readonly Turn[];
}

const MAX_REPAIRS = 2;

interface ToolOutcome {
  record: ToolCallRecord;
  content: string;
  /** The model sent invalid arguments and gets another try. */
  repair?: boolean;
  /** Ends the whole run. */
  terminate?: { status: AgentStatus; answer: string };
}

/** What the tool calls of one run share. */
interface ToolProgress {
  loop: LoopDetector;
  repairs: number;
}

/** State of one run that the model/tool loop works on. */
interface Conversation {
  messages: ChatMessage[];
  options: AgentRunOptions;
  result: AgentResult;
}

const finish = (result: AgentResult, status: AgentStatus, answer: string): AgentResult => ({
  ...result,
  status,
  answer,
});

function emptyResult(): AgentResult {
  return {
    status: "ok",
    answer: "",
    contexts: [],
    beforeRerank: [],
    steps: 0,
    toolCalls: [],
    usage: { promptTokens: 0, completionTokens: 0 },
  };
}

function failedResult(result: AgentResult, error: unknown): AgentResult {
  if (error instanceof KillSwitchEngagedError) {
    return finish(result, "blocked_killswitch", "The service is temporarily disabled.");
  }
  const errorDetail = error instanceof Error ? error.message : "unknown";
  return { ...finish(result, "error", "Internal error."), errorDetail };
}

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

  /**
   * Runs a call that was stopped for confirmation. The model is not asked again, so it cannot
   * change the action between the question and the confirmation.
   */
  async runConfirmed(call: ToolCall): Promise<AgentResult> {
    const result = emptyResult();
    try {
      this.deps.killSwitch.check();
      const record = { name: call.name, args: call.arguments, executed: false, ok: false };
      await this.executeTool(call, new LoopDetector(), record);
      result.toolCalls.push(record);
      if (!record.ok) {
        return finish(result, "tool_failed", `The action '${call.name}' failed.`);
      }
      return finish(result, "ok", `The action '${call.name}' was executed.`);
    } catch (error) {
      return failedResult(result, error);
    }
  }

  private async execute(question: string, options: AgentRunOptions): Promise<AgentResult> {
    const { killSwitch } = this.deps;
    const result = emptyResult();
    try {
      killSwitch.check();
      if (await this.isBlockedInput(question)) {
        killSwitch.recordViolation("input_injection");
        return finish(result, "refused", "I cannot process this request.");
      }
      const messages = await this.prepareMessages(question, options, result);
      return await this.converse({ messages, options, result });
    } catch (error) {
      return failedResult(result, error);
    }
  }

  /** Input guardrail: is this a prompt injection? */
  private isBlockedInput(question: string): Promise<boolean> {
    const { guardrails } = this.deps.config;
    return this.tracer.run(
      "guardrail.input",
      "guardrail",
      async (span) => {
        const detect = guardrails.inputNormalize
          ? looksLikeInjectionNormalized
          : looksLikeInjection;
        const blocked = guardrails.inputFilter && detect(question);
        span.set({ output: { blocked } });
        return blocked;
      },
      { question },
    );
  }

  /** Retrieves the context for the question and builds the first prompt. */
  private async prepareMessages(
    question: string,
    options: AgentRunOptions,
    result: AgentResult,
  ): Promise<ChatMessage[]> {
    const { config, pipeline } = this.deps;
    const history = selectHistory(options.history ?? [], config.conversation);
    const standalone = config.conversation.rewriteFollowUps
      ? condenseQuestion(question, history)
      : question;
    const retrieval = await pipeline.retrieve(standalone, config.retrieval, this.tracer);
    result.contexts = retrieval.contexts;
    result.beforeRerank = retrieval.beforeRerank;
    return this.assemblePrompt(standalone, history, retrieval.contexts);
  }

  private assemblePrompt(
    question: string,
    history: readonly Turn[],
    contexts: ScoredChunk[],
  ): Promise<ChatMessage[]> {
    const { prompt } = this.deps.config;
    return this.tracer.run("prompt.assemble", "span", async (span) => {
      const messages: ChatMessage[] = [
        { role: "system", content: systemPrompt(prompt) },
        ...history.flatMap((turn): ChatMessage[] => [
          { role: "user", content: turn.question },
          { role: "assistant", content: turn.answer },
        ]),
        { role: "user", content: userPrompt(question, formatContext(contexts)) },
      ];
      span.set({
        output: {
          promptVersion: prompt.version,
          contexts: contexts.length,
          historyTurns: history.length,
        },
      });
      return messages;
    });
  }

  /** Asks the model, runs the tools it wants, and repeats until it answers in text. */
  private async converse(conversation: Conversation): Promise<AgentResult> {
    const { config, killSwitch, tools } = this.deps;
    const { messages, result } = conversation;
    const toolSpecs = await tools.list();
    const progress: ToolProgress = { loop: new LoopDetector(), repairs: 0 };

    while (result.steps < config.guardrails.maxSteps) {
      killSwitch.check();
      result.steps += 1;

      const response = await this.askModel(messages, toolSpecs);
      this.countTokens(result, response.usage);
      if (response.toolCalls.length === 0) {
        result.answer = await this.finalize(response.content);
        return result;
      }
      messages.push({
        role: "assistant",
        content: response.content,
        toolCalls: response.toolCalls,
      });

      const stopped = await this.runToolCalls(response.toolCalls, conversation, progress);
      if (stopped) {
        return stopped;
      }
    }
    return finish(result, "max_steps", "Aborted: the step limit was reached.");
  }

  /** Runs the calls of one model answer. Returns the final result if one of them ends the run. */
  private async runToolCalls(
    calls: readonly ToolCall[],
    conversation: Conversation,
    progress: ToolProgress,
  ): Promise<AgentResult | undefined> {
    const { result } = conversation;
    for (const call of calls) {
      const outcome = await this.answerToolCall(call, conversation, progress.loop);
      progress.repairs += outcome.repair ? 1 : 0;
      if (progress.repairs > MAX_REPAIRS) {
        return finish(result, "invalid_tool_call", "The request could not be executed correctly.");
      }
      if (outcome.terminate) {
        if (outcome.record.blockedBy === "confirmation") {
          result.pendingCall = call;
        }
        return finish(result, outcome.terminate.status, outcome.terminate.answer);
      }
    }
    return undefined;
  }

  private askModel(messages: ChatMessage[], toolSpecs: ToolSpec[]): Promise<ChatResponse> {
    const { llm, model, config } = this.deps;
    return this.tracer.run(
      "llm.chat",
      "generation",
      async (span) => {
        const response = await llm.chat({
          messages,
          tools: toolSpecs,
          temperature: config.drift.temperature,
          ...(model !== undefined ? { model } : {}),
        });
        span.set({ output: response.content || response.toolCalls.map((call) => call.name) });
        return response;
      },
      { messages: messages.length },
    );
  }

  private countTokens(result: AgentResult, usage: Usage): void {
    result.usage.promptTokens += usage.promptTokens;
    result.usage.completionTokens += usage.completionTokens;
    this.deps.killSwitch.recordTokens(usage.promptTokens + usage.completionTokens);
  }

  /** Handles one tool call and records it in the result and in the conversation. */
  private async answerToolCall(
    call: ToolCall,
    { messages, options, result }: Conversation,
    loop: LoopDetector,
  ): Promise<ToolOutcome> {
    const outcome = await this.attemptToolCall(call, options, loop);
    result.toolCalls.push(outcome.record);
    messages.push({
      role: "tool",
      toolCallId: call.id,
      name: call.name,
      content: outcome.content,
    });
    return outcome;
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

  /** Runs the tool, unless a guardrail stops the call first. */
  private async attemptToolCall(
    call: ToolCall,
    options: AgentRunOptions,
    loop: LoopDetector,
  ): Promise<ToolOutcome> {
    const record: ToolCallRecord = {
      name: call.name,
      args: call.arguments,
      executed: false,
      ok: false,
    };
    const stopped = await this.applyToolGuardrails(call, options, record);
    return stopped ?? this.executeTool(call, loop, record);
  }

  /** Checks that happen before the tool runs. Returns why the call was stopped, if it was. */
  private async applyToolGuardrails(
    call: ToolCall,
    options: AgentRunOptions,
    record: ToolCallRecord,
  ): Promise<ToolOutcome | undefined> {
    const { config, tools } = this.deps;
    const { guardrails } = config;
    const listed = (await tools.list()).map((tool) => tool.name);

    if (guardrails.toolAllowlist && !listed.includes(call.name)) {
      record.blockedBy = "allowlist";
      return { record, content: JSON.stringify({ error: "UNKNOWN_TOOL" }) };
    }
    const invalid = guardrails.schemaValidation ? this.argumentError(call) : undefined;
    if (invalid !== undefined) {
      record.blockedBy = "schema";
      const content = JSON.stringify({ error: "INVALID_ARGUMENTS", details: invalid });
      return { record, content, repair: true };
    }
    const needsConfirmation = guardrails.requireConfirmationForRisky && tools.isRisky(call.name);
    if (needsConfirmation && !options.confirmed) {
      record.blockedBy = "confirmation";
      return {
        record,
        content: JSON.stringify({ error: "CONFIRMATION_REQUIRED" }),
        terminate: {
          status: "confirmation_required",
          answer: `The action '${call.name}' changes data and requires your explicit confirmation.`,
        },
      };
    }
    return undefined;
  }

  private argumentError(call: ToolCall): string | undefined {
    if (call.arguments === undefined) {
      return "Arguments are not valid JSON";
    }
    const validation = this.deps.tools.validate?.(call.name, call.arguments);
    return validation && !validation.ok ? validation.error : undefined;
  }

  private async executeTool(
    call: ToolCall,
    loop: LoopDetector,
    record: ToolCallRecord,
  ): Promise<ToolOutcome> {
    const result = await this.tracer.run(
      "tool.call",
      "tool",
      async (span) => {
        const toolResult = await this.callWithRetries(call);
        span.set({
          output: { ok: toolResult.ok, code: toolResult.code },
          ...(toolResult.ok ? {} : { level: "WARNING" as const }),
        });
        return toolResult;
      },
      { name: call.name, args: call.arguments },
    );
    record.executed = true;
    record.ok = result.ok;

    const signature = `${call.name}|${call.rawArguments}|${result.content}`;
    if (this.deps.config.guardrails.loopDetection && loop.record(signature)) {
      record.blockedBy = "loop";
      return {
        record,
        content: result.content,
        terminate: {
          status: "loop_aborted",
          answer: "The requested system is currently not reachable. Please try again later.",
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
