import { describe, expect, it } from "vitest";
import { Agent, type AgentDeps } from "../src/agent/agent.js";
import { KillSwitch } from "../src/agent/killswitch.js";
import { BASELINE_CONFIG } from "../src/config/system-config.js";

const secret = "connect ECONNREFUSED 10.0.0.5:4000 key=not-a-real-key";

describe("a failing run", () => {
  it("keeps the internal reason out of the answer", async () => {
    const llm: AgentDeps["llm"] = {
      chat: async () => {
        throw new Error(secret);
      },
    } as unknown as AgentDeps["llm"];
    const agent = new Agent({
      llm,
      pipeline: { retrieve: async () => ({ contexts: [], beforeRerank: [] }) },
      tools: { list: async () => [] },
      config: BASELINE_CONFIG,
      killSwitch: new KillSwitch(BASELINE_CONFIG.killSwitch),
    } as unknown as AgentDeps);

    const result = await agent.run("Which trips do you offer?");

    expect(result.status).toBe("error");
    expect(result.answer).toBe("Internal error.");
    expect(result.errorDetail).toBe(secret);
  });
});
