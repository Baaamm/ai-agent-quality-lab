import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { isMainModule } from "../util/main-module.js";
import { defaultTools, type ToolDef } from "./tools.js";

/** Real MCP server (stdio). The SDK validates arguments against each tool's zod schema. */
export function createMcpServer(defs: ToolDef[] = defaultTools): McpServer {
  const server = new McpServer({ name: "testcomp-it-tools", version: "0.1.0" });
  for (const def of defs) {
    const shape = (def.schema as unknown as { shape: Record<string, never> }).shape;
    server.registerTool(
      def.name,
      {
        description: def.description,
        inputSchema: shape,
        annotations: { destructiveHint: def.risky, readOnlyHint: !def.risky },
      },
      async (args: unknown) => ({
        content: [{ type: "text" as const, text: await def.handler(args as never) }],
      }),
    );
  }
  return server;
}

if (isMainModule(import.meta.url)) {
  await createMcpServer().connect(new StdioServerTransport());
}
