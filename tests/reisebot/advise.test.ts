import { describe, expect, it, vi } from "vitest";
import { groqAdvisor, runTool } from "../../src/reisebot/advise.js";
import { Bot } from "../../src/reisebot/bot.js";
import { loadConfig } from "../../src/reisebot/config.js";
import { toolProblems } from "../../src/reisebot/evaluate.js";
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
    expect(advice).toEqual({
      reply: "Rom kostet 498 €.",
      calls: [
        { name: "suche_reisen", args: { ziel: "Rom" } },
        { name: "lies_regeln", args: {} },
      ],
    });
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
      async () => ({ reply: "Rom.", calls: [{ name: "suche_reisen", args: {} }] }),
    );
    const turn = await bot.send("s", "Rom oder Kreta?");
    expect(turn.path).toEqual(["einordnen", "beraten"]);
    expect(turn.tools).toEqual(["suche_reisen"]);
  });
});

describe("advisor tools", () => {
  const run = (name: string, args: Record<string, unknown>) =>
    runTool(new MemoryStore(), { name, args });
  const cancel = (datum: string) => run("berechne_storno", { reise: "R1", datum, personen: 2 });

  it("charges the fee only inside the last 30 days", async () => {
    expect(JSON.parse(await cancel("2027-04-07"))).toEqual({ tageVorAbreise: 30, gebuehrEuro: 0 });
    expect(JSON.parse(await cancel("2027-04-08"))).toEqual({
      tageVorAbreise: 29,
      gebuehrEuro: 199.2,
    });
    expect(await cancel("bald")).toContain("Ungültige");
  });

  it("returns the invented temperature for a month", async () => {
    expect(JSON.parse(await run("wetter", { ziel: "rom", monat: 5 }))).toMatchObject({ grad: 23 });
    expect(await run("wetter", { ziel: "Oslo", monat: 5 })).toContain("keine");
  });
});

describe("tool grading", () => {
  const test = {
    expect: [{ tool: "wetter", args: { ziel: "Rom", monat: 5 } }],
    forbid: ["lies_regeln"],
  };
  const rom = { name: "wetter", args: { ziel: "rom", monat: "5" } };

  it("accepts the right call", () => {
    expect(toolProblems(test, [rom])).toEqual([]);
  });

  it("reports wrong arguments, forbidden and repeated calls", () => {
    const wrong = { name: "wetter", args: { ziel: "Rom", monat: 6 } };
    expect(toolProblems(test, [wrong])).toHaveLength(1);
    expect(toolProblems(test, [rom, { name: "lies_regeln", args: {} }])).toHaveLength(1);
    expect(toolProblems(test, [rom, rom])).toHaveLength(1);
  });
});
