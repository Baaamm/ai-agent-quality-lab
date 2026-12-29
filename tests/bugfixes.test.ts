import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.js";
import { LlmJudge } from "../src/eval/judge.js";
import { runGoldenCommand } from "../src/golden-cli.js";
import type { ChatClient } from "../src/llm/types.js";
import { queueSchema } from "../src/sim/review-queue.js";
import { readReviewed } from "../src/training/files.js";
import { isMainModule } from "../src/util/main-module.js";
import { DATA } from "./helpers.js";

describe("golden-apply with a broken rejected.json", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "golden-"));
    await cp(DATA, join(dir, "data"), { recursive: true });
    await writeFile(join(dir, "candidates.json"), "[]");
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const apply = () =>
    runGoldenCommand("golden-apply", {
      dataDir: join(dir, "data"),
      reportDir: dir,
      env: loadEnv({}),
      file: join(dir, "candidates.json"),
      limit: 10,
    });

  it("stops and leaves the file as it is", async () => {
    const rejected = join(dir, "data", "golden", "rejected.json");
    await writeFile(rejected, '["kept question",');
    await expect(apply()).rejects.toThrow(SyntaxError);
    expect(await readFile(rejected, "utf8")).toBe('["kept question",');
  });

  it("works without the file", async () => {
    await rm(join(dir, "data", "golden", "rejected.json"), { force: true });
    await expect(apply()).resolves.toBe(0);
  });
});

describe("review queue file", () => {
  const queue = (decision: string) => ({
    createdAt: "2026-01-01T00:00:00Z",
    baseOverall: 0.5,
    items: [{ id: "a", title: "A", rationale: "r", findings: [], patch: {}, decision }],
  });

  it("rejects a misspelled decision instead of ignoring it", () => {
    expect(queueSchema.safeParse(queue("approve")).success).toBe(true);
    expect(queueSchema.safeParse(queue("approved")).success).toBe(false);
  });
});

describe("LLM judge", () => {
  const judgeAnswering = (content: string) => {
    const llm: ChatClient = {
      chat: async () => ({
        content,
        toolCalls: [],
        usage: { promptTokens: 0, completionTokens: 0 },
        model: "stub",
      }),
    };
    return new LlmJudge(llm, "stub");
  };
  const input = { question: "q", answer: "a", contexts: [], expectedAnswer: "e" };

  it.each(["no score here", "{score: 1}", '{"score": 7}'])(
    "names the judge output when it cannot use %s",
    async (content) => {
      await expect(judgeAnswering(content).score(input)).rejects.toThrow(
        "Judge returned unparsable output",
      );
    },
  );
});

describe("started-script check", () => {
  it("recognises a path with a space", () => {
    const file = "/tmp/my project/server.js";
    expect(isMainModule(pathToFileURL(file).href, file)).toBe(true);
    expect(isMainModule(pathToFileURL(file).href, "/tmp/other.js")).toBe(false);
  });
});

describe("reviewed labels file", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "reviewed-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("is empty as long as nothing was reviewed", () => {
    expect(readReviewed(join(dir, "reviewed.json"))).toEqual([]);
  });

  it("stops instead of dropping the decisions of a broken file", async () => {
    const file = join(dir, "reviewed.json");
    await writeFile(file, '[{"text": "Cancel?", "label": "rulez"}]');
    expect(() => readReviewed(file)).toThrow();
  });
});
