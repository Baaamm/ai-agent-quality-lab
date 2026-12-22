import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { ToolSpec } from "../llm/types.js";
import type { ExecutedCall, ToolExecutor, ToolResult } from "./types.js";

/** ToolExecutor backed by a real MCP server over stdio. Validation happens server-side. */
export class McpToolExecutor implements ToolExecutor {
  readonly executed: ExecutedCall[] = [];
  private readonly client = new Client({ name: "llm-eval-lab", version: "0.1.0" });
  private risky = new Set<string>();

  static async connect(command: string, args: string[]): Promise<McpToolExecutor> {
    const executor = new McpToolExecutor();
    await executor.client.connect(new StdioClientTransport({ command, args }));
    await executor.list();
    return executor;
  }

  async list(): Promise<ToolSpec[]> {
    const { tools } = await this.client.listTools();
    this.risky = new Set(
      tools.filter((t) => t.annotations?.destructiveHint === true).map((t) => t.name),
    );
    return tools.map((t) => ({
      name: t.name,
      description: t.description ?? "",
      parameters: t.inputSchema as Record<string, unknown>,
    }));
  }

  isRisky(name: string): boolean {
    return this.risky.has(name);
  }

  async call(name: string, args: unknown): Promise<ToolResult> {
    const result = await this.client.callTool({
      name,
      arguments: (args ?? {}) as Record<string, unknown>,
    });
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content
      .map((c: { type: string; text?: string }) => (c.type === "text" ? (c.text ?? "") : ""))
      .join("\n");
    const ok = result.isError !== true;
    this.executed.push({ name, args, ok, schemaValid: ok, risky: this.isRisky(name) });
    return ok ? { ok, content: text } : { ok, content: text, code: "TOOL_ERROR", retryable: false };
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}
