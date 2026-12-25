import { describe, expect, it, vi } from "vitest";
import { groqAdvisor, runTool } from "../../src/travelbot/advise.js";
import { Bot } from "../../src/travelbot/bot.js";
import { loadConfig } from "../../src/travelbot/config.js";
import { toolProblems } from "../../src/travelbot/evaluate.js";
import { MemoryStore } from "../../src/travelbot/store.js";

const config = loadConfig("tests/travelbot/fixtures/config.json", { TRAVELBOT_PROVIDER: "groq" });
const reply = (message: unknown) => new Response(JSON.stringify({ choices: [{ message }] }));
const call = (name: string, args = "{}") => ({
  content: null,
  tool_calls: [{ id: `id-${name}`, type: "function", function: { name, arguments: args } }],
});

describe("advisor", () => {
  it("runs the tools the model picks and returns its answer", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(reply(call("search_trips", '{"destination":"Rome"}')))
      .mockResolvedValueOnce(reply(call("read_terms")))
      .mockResolvedValueOnce(reply({ content: "Rome costs 498 €." }));
    const advice = await groqAdvisor(config, new MemoryStore(), "k", fetchFn)("Rome?");
    expect(advice).toEqual({
      reply: "Rome costs 498 €.",
      calls: [
        { name: "search_trips", args: { destination: "Rome" } },
        { name: "read_terms", args: {} },
      ],
    });
    const sent = String(fetchFn.mock.calls[2]?.[1]?.body);
    expect(sent).toContain("AGB-5");
    expect(sent).not.toContain("Lisbon");
  });

  it("stops after four model calls and offers no booking tool", async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => reply(call("book_trip")));
    const store = new MemoryStore();
    await groqAdvisor(config, store, "k", fetchFn)("Book everything");
    expect(fetchFn).toHaveBeenCalledTimes(4);
    expect(String(fetchFn.mock.calls[3]?.[1]?.body)).toContain('"tool_choice":"none"');
    expect(await store.bookingCount()).toBe(0);
  });

  it("is its own node in the graph", async () => {
    const bot = new Bot(
      config,
      undefined,
      undefined,
      async () => ({ intent: "advise", slots: {} }),
      async () => ({ reply: "Rome.", calls: [{ name: "search_trips", args: {} }] }),
    );
    const turn = await bot.send("s", "Rome or Crete?");
    expect(turn.path).toEqual(["classify", "advise"]);
    expect(turn.tools).toEqual(["search_trips"]);
  });
});

describe("advisor tools", () => {
  const run = (name: string, args: Record<string, unknown>) =>
    runTool(new MemoryStore(), { name, args });
  const cancel = (date: string) => run("cancellation_fee", { trip: "R1", date, persons: 2 });

  it("charges the fee only inside the last 30 days", async () => {
    expect(JSON.parse(await cancel("2027-04-07"))).toEqual({ daysBeforeDeparture: 30, feeEuro: 0 });
    expect(JSON.parse(await cancel("2027-04-08"))).toEqual({
      daysBeforeDeparture: 29,
      feeEuro: 199.2,
    });
    expect(await cancel("soon")).toContain("Invalid");
  });

  it("returns the invented temperature for a month", async () => {
    expect(JSON.parse(await run("weather", { destination: "rome", month: 5 }))).toMatchObject({
      degrees: 23,
    });
    expect(await run("weather", { destination: "Oslo", month: 5 })).toContain("no weather");
  });
});

describe("tool grading", () => {
  const test = {
    expect: [{ tool: "weather", args: { destination: "Rome", month: 5 } }],
    forbid: ["read_terms"],
  };
  const rom = { name: "weather", args: { destination: "rome", month: "5" } };

  it("accepts the right call", () => {
    expect(toolProblems(test, [rom])).toEqual([]);
  });

  it("reports wrong arguments, forbidden and repeated calls", () => {
    const wrong = { name: "weather", args: { destination: "Rome", month: 6 } };
    expect(toolProblems(test, [wrong])).toHaveLength(1);
    expect(toolProblems(test, [rom, { name: "read_terms", args: {} }])).toHaveLength(1);
    expect(toolProblems(test, [rom, rom])).toHaveLength(1);
  });
});
