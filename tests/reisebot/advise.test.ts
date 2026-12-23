import { describe, expect, it, vi } from "vitest";
import { groqAdvisor } from "../../src/reisebot/advise.js";
import { Bot } from "../../src/reisebot/bot.js";
import { loadConfig } from "../../src/reisebot/config.js";
import { MemoryStore } from "../../src/reisebot/store.js";

const config = loadConfig("tests/reisebot/fixtures/config.json", { REISEBOT_PROVIDER: "groq" });
const reply = (message: unknown) => new Response(JSON.stringify({ choices: [{ message }] }));
const call = (name: string, args = "{}") => ({
  content: null,
  tool_calls: [{ id: `id-${name}`, type: "function", function: { name, arguments: args } }],
});

describe("advisor", () => {
  it("runs the tools the model picks and returns its answer", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply(call("suche_reisen", '{"ziel":"Rom"}')))
      .mockResolvedValueOnce(reply(call("lies_regeln")))
      .mockResolvedValueOnce(reply({ content: "Rom kostet 498 €." }));
    const advice = await groqAdvisor(config, new MemoryStore(), "k", fetchFn)("Rom?");
    expect(advice).toEqual({ reply: "Rom kostet 498 €.", tools: ["suche_reisen", "lies_regeln"] });
    const sent = String(fetchFn.mock.calls[2]?.[1]?.body);
    expect(sent).toContain("AGB-5");
    expect(sent).not.toContain("Lissabon");
  });

  it("stops after four model calls and offers no booking tool", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply(call("buche_reise")));
    const store = new MemoryStore();
    await groqAdvisor(config, store, "k", fetchFn)("Buche alles");
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(String(fetchFn.mock.calls[3]?.[1]?.body)).toContain('"tool_choice":"none"');
    expect(await store.bookingCount()).toBe(0);
  });

  it("is its own node in the graph", async () => {
    const bot = new Bot(
      config,
      undefined,
      undefined,
      async () => ({ intent: "beraten", slots: {} }),
      async () => ({ reply: "Rom.", tools: ["suche_reisen"] }),
    );
    const turn = await bot.send("s", "Rom oder Kreta?");
    expect(turn.path).toEqual(["einordnen", "beraten"]);
    expect(turn.tools).toEqual(["suche_reisen"]);
  });
});
