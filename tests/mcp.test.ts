import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpToolExecutor } from "../src/mcp/client.js";

let mcp: McpToolExecutor;
const server = new URL("../src/mcp/server.ts", import.meta.url).pathname;

beforeAll(async () => {
  mcp = await McpToolExecutor.connect(process.execPath, ["--import", "tsx", server]);
});
afterAll(async () => mcp.close());

describe("real MCP server over stdio", () => {
  it("lists tools with JSON schemas and marks the risky one", async () => {
    const tools = await mcp.list();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "cancel_booking",
      "get_complaint_status",
      "list_open_complaints",
    ]);
    expect(mcp.isRisky("cancel_booking")).toBe(true);
    expect(mcp.isRisky("get_complaint_status")).toBe(false);
  });

  it("calls a tool", async () => {
    const r = await mcp.call("get_complaint_status", { complaintId: "REK-1003" });
    expect(r.ok).toBe(true);
    expect(JSON.parse(r.content)).toMatchObject({ complaintId: "REK-1003", priority: "P1" });
  });

  it("validates arguments on the server", async () => {
    const r = await mcp.call("get_complaint_status", { complaintId: 1001 });
    expect(r.ok).toBe(false);
  });
});
