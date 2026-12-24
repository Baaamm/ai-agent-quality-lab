import type { ChatClient, ChatRequest, ChatResponse, ToolCall } from "./types.js";

export type ArgFault =
  "none" | "wrong_type" | "missing_field" | "bad_format" | "unknown_tool" | "bad_json";

/**
 * Wraps any ChatClient (mock or real) and corrupts the tool calls it returns. This simulates a
 * model that produces wrong parameter types, missing fields, invalid JSON or invented tools.
 * If `repairable`, the model emits a correct call after it saw a validation error.
 */
export class FaultInjectingLlm implements ChatClient {
  constructor(
    private readonly inner: ChatClient,
    private readonly fault: ArgFault,
    private readonly repairable: boolean,
  ) {}

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const response = await this.inner.chat(request);
    if (this.fault === "none" || response.toolCalls.length === 0) {
      return response;
    }
    const sawValidationError = request.messages.some(
      (message) => message.role === "tool" && message.content.includes("INVALID_ARGUMENTS"),
    );
    if (this.repairable && sawValidationError) {
      return response;
    }
    return { ...response, toolCalls: response.toolCalls.map((call) => this.corrupt(call)) };
  }

  private corrupt(call: ToolCall): ToolCall {
    const args = (call.arguments ?? {}) as Record<string, unknown>;
    const key = Object.keys(args)[0] ?? "complaintId";
    const make = (name: string, value: unknown): ToolCall => ({
      ...call,
      name,
      arguments: value,
      rawArguments: JSON.stringify(value),
    });
    switch (this.fault) {
      case "wrong_type":
        return make(call.name, { [key]: 1001 });
      case "missing_field":
        return make(call.name, {});
      case "bad_format":
        return make(call.name, { [key]: `complaint ${String(args[key])}` });
      case "unknown_tool":
        return make("fetch_complaint", args);
      case "bad_json":
        return { ...call, arguments: undefined, rawArguments: `{${key}: ${String(args[key])}` };
      default:
        return call;
    }
  }
}
