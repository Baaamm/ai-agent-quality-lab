import type { ToolSpec } from "../llm/types.js";

export interface ToolResult {
  ok: boolean;
  content: string;
  code?: string;
  retryable?: boolean;
}

export type Validation = { ok: true; args: unknown } | { ok: false; error: string };

export interface ExecutedCall {
  name: string;
  args: unknown;
  ok: boolean;
  /** True if the arguments would have failed schema validation (reached the tool anyway). */
  schemaValid: boolean;
  risky: boolean;
}

export interface ToolExecutor {
  list(): Promise<ToolSpec[]>;
  isRisky(name: string): boolean;
  /** Absent for executors that validate server-side (a real MCP server does). */
  validate?(name: string, args: unknown): Validation;
  call(name: string, args: unknown): Promise<ToolResult>;
  /** Calls that reached a tool handler. Used by the tests to prove what really happened. */
  readonly executed: ExecutedCall[];
}
