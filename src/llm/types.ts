/** Provider-neutral chat types. The wire format is the OpenAI-compatible HTTP API
 *  that Ollama (`/v1`) and the LiteLLM proxy both speak. No vendor SDK is used. */

export interface ToolCall {
  id: string;
  name: string;
  /** Parsed arguments. `undefined` when the model produced unparsable JSON. */
  arguments: unknown;
  rawArguments: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema describing the arguments object. */
  parameters: Record<string, unknown>;
}

export interface ChatRequest {
  messages: ChatMessage[];
  model?: string;
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export interface ChatResponse {
  content: string;
  toolCalls: ToolCall[];
  usage: Usage;
  model: string;
}

export interface ChatClient {
  chat(request: ChatRequest): Promise<ChatResponse>;
}

export interface Embedder {
  readonly name: string;
  embed(texts: string[]): Promise<number[][]>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = "LlmError";
  }
}
