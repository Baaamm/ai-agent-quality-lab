import { z } from "zod";

export interface LangfuseApi {
  baseUrl: string;
  publicKey: string;
  secretKey: string;
}

export const SCORE = "travelbot.notUnderstood";
export const SPAN = "travelbot.turn";

export function langfuseApi(env: NodeJS.ProcessEnv = process.env): LangfuseApi | undefined {
  const { LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY } = env;
  if (!LANGFUSE_BASE_URL || !LANGFUSE_PUBLIC_KEY || !LANGFUSE_SECRET_KEY) {
    return undefined;
  }
  return {
    baseUrl: LANGFUSE_BASE_URL.replace(/\/+$/, ""),
    publicKey: LANGFUSE_PUBLIC_KEY,
    secretKey: LANGFUSE_SECRET_KEY,
  };
}

async function request(
  api: LangfuseApi,
  path: string,
  fetchFn: typeof fetch,
  body?: unknown,
): Promise<unknown> {
  const auth = Buffer.from(`${api.publicKey}:${api.secretKey}`).toString("base64");
  const res = await fetchFn(`${api.baseUrl}${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Basic ${auth}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Langfuse ${path.split("?")[0]}: HTTP ${res.status}`);
  }
  return res.json();
}

/** 1 if the bot fell back to its generic answer. */
export async function sendScore(
  api: LangfuseApi,
  traceId: string,
  value: 0 | 1,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  await request(api, "/api/public/scores", fetchFn, {
    traceId,
    name: SCORE,
    value,
    dataType: "NUMERIC",
  });
}

const Meta = z.object({ cursor: z.string().nullish() }).optional();
const Scores = z.object({
  data: z.array(
    z.object({ value: z.number(), subject: z.object({ kind: z.string(), id: z.string() }) }),
  ),
  meta: Meta,
});
const Observations = z.object({
  data: z.array(z.object({ traceId: z.string(), input: z.string().nullish() })),
  meta: Meta,
});

/** Upper bound, so a server that always returns a cursor cannot keep the loop running. */
const MAX_PAGES = 50;

async function pages<T>(
  load: (
    cursor: string,
  ) => Promise<{ data: T[]; meta?: { cursor?: string | null | undefined } | undefined }>,
): Promise<T[]> {
  const all: T[] = [];
  let cursor = "";
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await load(cursor);
    all.push(...page.data);
    if (!page.meta?.cursor) {
      break;
    }
    cursor = `&cursor=${encodeURIComponent(page.meta.cursor)}`;
  }
  return all;
}

function asText(input: string): string {
  try {
    const parsed: unknown = JSON.parse(input);
    return typeof parsed === "string" ? parsed : input;
  } catch {
    return input;
  }
}

/** All scored turns since `from`, with the customer message. Uses the Langfuse v4 read APIs. */
export async function readTurns(
  api: LangfuseApi,
  from: Date,
  fetchFn: typeof fetch = fetch,
): Promise<{ message: string; notUnderstood: boolean }[]> {
  const since = encodeURIComponent(from.toISOString());
  const until = encodeURIComponent(new Date(Date.now() + 60_000).toISOString());
  const scores = await pages(async (cursor) =>
    Scores.parse(
      await request(
        api,
        `/api/public/v3/scores?name=${SCORE}&fromTimestamp=${since}&fields=subject&limit=100${cursor}`,
        fetchFn,
      ),
    ),
  );
  const observations = await pages(async (cursor) =>
    Observations.parse(
      await request(
        api,
        `/api/public/v2/observations?name=${SPAN}&fromStartTime=${since}&toStartTime=${until}&fields=core,basic,io&limit=1000${cursor}`,
        fetchFn,
      ),
    ),
  );
  const messages = new Map(
    observations.map((observation) => [observation.traceId, asText(observation.input ?? "")]),
  );
  return scores.flatMap((score) => {
    const message = messages.get(score.subject.id);
    return message ? [{ message, notUnderstood: score.value === 1 }] : [];
  });
}
