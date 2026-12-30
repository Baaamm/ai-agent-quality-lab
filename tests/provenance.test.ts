import { describe, expect, it } from "vitest";
import { buildProvenance, contentHash, ollamaDigest } from "../src/util/provenance.js";

const input = { seed: 42, promptHash: "p", datasetHash: "d", models: [] };

const answerWith = (body: unknown, status = 200): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

describe("contentHash", () => {
  it("is the same for the same content and differs after one changed character", () => {
    expect(contentHash("Book R3")).toBe(contentHash("Book R3"));
    expect(contentHash("Book R3")).not.toBe(contentHash("Book R4"));
    expect(contentHash([{ a: 1 }])).toBe(contentHash(JSON.stringify([{ a: 1 }])));
  });
});

describe("buildProvenance", () => {
  it("takes commit and container digest from the environment", () => {
    const env = { GITHUB_SHA: "abc", CONTAINER_DIGEST: "sha256:123" };
    expect(buildProvenance(input, env, new Date("2026-12-30T10:00:00Z"))).toEqual({
      createdAt: "2026-12-30T10:00:00.000Z",
      commit: "abc",
      containerDigest: "sha256:123",
      ...input,
    });
  });

  it("says null instead of guessing", () => {
    const provenance = buildProvenance(input, {});
    expect(provenance.commit).toBeNull();
    expect(provenance.containerDigest).toBeNull();
  });
});

describe("ollamaDigest", () => {
  const tags = { models: [{ name: "travelbot-intent:latest", digest: "3be4" }] };

  it("finds a model with and without the tag latest", async () => {
    const url = "http://ollama:11434/v1";
    expect(await ollamaDigest(url, "travelbot-intent", answerWith(tags))).toBe("3be4");
    expect(await ollamaDigest(url, "travelbot-intent:latest", answerWith(tags))).toBe("3be4");
  });

  it("is null for an unknown model, an error status and an unreachable server", async () => {
    const unreachable = (async () => {
      throw new Error("down");
    }) as typeof fetch;
    expect(await ollamaDigest("http://x", "other", answerWith(tags))).toBeNull();
    expect(await ollamaDigest("http://x", "other", answerWith({}, 404))).toBeNull();
    expect(await ollamaDigest("http://x", "other", unreachable)).toBeNull();
  });
});
