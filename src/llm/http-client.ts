import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import {
  type ChatClient,
  type ChatRequest,
  type ChatResponse,
  type Embedder,
  LlmError,
  type ToolCall,
} from "./types.js";

export interface HttpLlmOptions {
  /** e.g. http://ollama:11434/v1 or http://litellm:4000/v1 */
  baseUrl: string;
  apiKey?: string | undefined;
  model: string;
  timeoutMs?: number;
  maxRetries?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
}

const chatResponseSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable().optional(),
          tool_calls: z
            .array(
              z.object({
                id: z.string().optional(),
                function: z.object({
                  name: z.string(),
                  arguments: z.union([z.string(), z.record(z.string(), z.unknown())]),
                }),
              }),
            )
            .optional(),
        }),
      }),
    )
    .min(1),
  usage: z
    .object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() })
    .optional(),
});

const embeddingResponseSchema = z.object({
  data: z.array(z.object({ index: z.number().optional(), embedding: z.array(z.number()) })),
});

function parseArguments(raw: string | Record<string, unknown>): { parsed: unknown; raw: string } {
  if (typeof raw !== "string") {
    return { parsed: raw, raw: JSON.stringify(raw) };
  }
  try {
    return { parsed: JSON.parse(raw) as unknown, raw };
  } catch {
    return { parsed: undefined, raw };
  }
}

type Message = ChatRequest["messages"][number];
type Tool = NonNullable<ChatRequest["tools"]>[number];

function toWireMessage({ role, content, name, toolCallId, toolCalls }: Message) {
  return {
    role,
    content,
    ...(name !== undefined ? { name } : {}),
    ...(toolCallId !== undefined ? { tool_call_id: toolCallId } : {}),
    ...(toolCalls !== undefined
      ? {
          tool_calls: toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.rawArguments },
          })),
        }
      : {}),
  };
}

const toWireTool = ({ name, description, parameters }: Tool) => ({
  type: "function",
  function: { name, description, parameters },
});

function toRequestBody(request: ChatRequest, defaultModel: string) {
  const { tools } = request;
  return {
    model: request.model ?? defaultModel,
    temperature: request.temperature ?? 0,
    ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
    messages: request.messages.map(toWireMessage),
    ...(tools !== undefined && tools.length > 0 ? { tools: tools.map(toWireTool) } : {}),
  };
}

type WireToolCalls = z.infer<typeof chatResponseSchema>["choices"][number]["message"]["tool_calls"];

function toToolCalls(calls: WireToolCalls = []): ToolCall[] {
  return calls.map((call, index) => {
    const args = parseArguments(call.function.arguments);
    return {
      id: call.id ?? `call_${index}`,
      name: call.function.name,
      arguments: args.parsed,
      rawArguments: args.raw,
    };
  });
}

/** Minimal OpenAI-compatible client over plain HTTP (fetch). Works with Ollama and LiteLLM. */
export class HttpLlmClient implements ChatClient, Embedder {
  readonly name: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(private readonly options: HttpLlmOptions) {
    this.name = options.model;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.maxRetries = options.maxRetries ?? 2;
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const body = toRequestBody(request, this.options.model);
    const json = await this.post("/chat/completions", body, request.signal);
    const parsed = chatResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new LlmError(`Unexpected chat response: ${parsed.error.message}`, false);
    }
    const choice = parsed.data.choices[0];
    if (choice === undefined) {
      throw new LlmError("Empty choices", false);
    }
    const { usage, model } = parsed.data;
    return {
      content: choice.message.content ?? "",
      toolCalls: toToolCalls(choice.message.tool_calls),
      usage: {
        promptTokens: usage?.prompt_tokens ?? 0,
        completionTokens: usage?.completion_tokens ?? 0,
      },
      model: model ?? this.options.model,
    };
  }

  async embed(texts: string[], model?: string): Promise<number[][]> {
    const json = await this.post("/embeddings", {
      model: model ?? this.options.model,
      input: texts,
    });
    const parsed = embeddingResponseSchema.safeParse(json);
    if (!parsed.success) {
      throw new LlmError(`Unexpected embeddings response: ${parsed.error.message}`, false);
    }
    return [...parsed.data.data]
      .sort((first, second) => (first.index ?? 0) - (second.index ?? 0))
      .map((item) => item.embedding);
  }

  private async post(path: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    const url = `${this.options.baseUrl.replace(/\/$/, "")}${path}`;
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        return await this.postOnce(url, body, signal);
      } catch (error) {
        lastError = error;
        const aborted = signal?.aborted ?? false;
        const retryable = error instanceof LlmError ? error.retryable : !aborted;
        if (!retryable || attempt === this.maxRetries) {
          break;
        }
        await sleep(200 * 2 ** attempt);
      }
    }
    if (lastError instanceof LlmError) {
      throw lastError;
    }
    throw new LlmError(`Request to ${url} failed: ${String(lastError)}`, true);
  }

  private async postOnce(url: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const response = await this.fetchImpl(url, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      const retryable = response.status === 429 || response.status >= 500;
      throw new LlmError(`HTTP ${response.status} from ${url}`, retryable, response.status);
    }
    return (await response.json()) as unknown;
  }

  private headers(): Record<string, string> {
    const { apiKey } = this.options;
    return {
      "content-type": "application/json",
      ...(apiKey !== undefined ? { authorization: `Bearer ${apiKey}` } : {}),
    };
  }
}

/** Adapter exposing the embeddings endpoint with a fixed embedding model. */
export class HttpEmbedder implements Embedder {
  readonly name: string;
  constructor(
    private readonly client: HttpLlmClient,
    private readonly model: string,
  ) {
    this.name = model;
  }
  embed(texts: string[]): Promise<number[][]> {
    return this.client.embed(texts, this.model);
  }
}
