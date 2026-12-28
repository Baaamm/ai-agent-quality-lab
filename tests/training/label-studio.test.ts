import { describe, expect, it } from "vitest";
import {
  LABEL_CONFIG,
  LabelStudioClient,
  parseExport,
  toTask,
} from "../../src/training/label-studio.js";

describe("label config", () => {
  it("offers every intent as a choice", () => {
    for (const intent of ["search", "rules", "book", "other"]) {
      expect(LABEL_CONFIG).toContain(`<Choice value="${intent}"/>`);
    }
  });
});

describe("toTask", () => {
  it("pre-selects the proposed label and shows the votes", () => {
    const task = toTask({
      text: "Can I cancel?",
      votes: { rules: "rules", seed: "rules" },
      label: "rules",
      status: "auto",
    });
    expect(task.data).toEqual({ text: "Can I cancel?", votes: "seed=rules, rules=rules" });
    expect(task.predictions[0]?.result[0]?.value.choices).toEqual(["rules"]);
  });
});

describe("parseExport", () => {
  const exported = [
    {
      data: { text: "old and new" },
      annotations: [
        { updated_at: "2026-12-28T10:00:00Z", result: [{ value: { choices: ["search"] } }] },
        { updated_at: "2026-12-28T11:00:00Z", result: [{ value: { choices: ["book"] } }] },
      ],
    },
    {
      data: { text: "skipped" },
      annotations: [{ was_cancelled: true, result: [{ value: { choices: ["rules"] } }] }],
    },
    { data: { text: "not looked at" }, annotations: [] },
    {
      data: { text: "unknown label" },
      annotations: [{ result: [{ value: { choices: ["advise"] } }] }],
    },
  ];

  it("takes the newest annotation and ignores skipped, missing and unknown ones", () => {
    expect(parseExport(exported)).toEqual([{ text: "old and new", label: "book" }]);
  });
});

describe("LabelStudioClient", () => {
  function fakeServer(existingTexts: string[]) {
    const calls: Array<{ method: string; url: string; body: unknown; auth: string | null }> = [];
    const fetchFn = (async (url: URL, init: RequestInit) => {
      const headers = new Headers(init.headers);
      calls.push({
        method: init.method ?? "GET",
        url: `${url.pathname}${url.search}`,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
        auth: headers.get("authorization"),
      });
      if (url.pathname === "/api/projects" && init.method === "GET") {
        return Response.json({ results: [] });
      }
      if (url.pathname === "/api/projects") {
        return Response.json({ id: 7 });
      }
      if (url.pathname.endsWith("/export")) {
        return Response.json(existingTexts.map((text) => ({ data: { text } })));
      }
      return Response.json({});
    }) as unknown as typeof fetch;
    return { calls, fetchFn };
  }

  it("creates the project with the label config and sends the token", async () => {
    const { calls, fetchFn } = fakeServer([]);
    const client = new LabelStudioClient({ baseUrl: "http://ls", token: "abc" }, fetchFn);
    expect(await client.ensureProject()).toBe(7);
    expect(calls[1]?.body).toMatchObject({ label_config: LABEL_CONFIG });
    expect(calls[0]?.auth).toBe("Token abc");
  });

  it("imports only tasks the project does not know yet", async () => {
    const { calls, fetchFn } = fakeServer(["known"]);
    const client = new LabelStudioClient(
      { baseUrl: "http://ls", token: "abc", scheme: "Bearer" },
      fetchFn,
    );
    const task = (text: string) => ({ data: { text, votes: "" }, predictions: [] });
    expect(await client.importNewTasks(7, [task("known"), task("fresh")])).toBe(1);
    const upload = calls.find((call) => call.url.endsWith("/import"));
    expect(upload?.body).toEqual([task("fresh")]);
    expect(upload?.auth).toBe("Bearer abc");
  });
});
