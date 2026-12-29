import { LangfuseSpanProcessor } from "@langfuse/otel";
import { propagateAttributes, startActiveObservation } from "@langfuse/tracing";
import { NodeSDK } from "@opentelemetry/sdk-node";
import type { Env } from "../config/env.js";
import type { SpanHandle, SpanKind, Tracer } from "./tracer.js";

export interface LangfuseHandle {
  tracer: Tracer;
  shutdown(): Promise<void>;
}

/** Runs `fn` inside a Langfuse observation and marks the observation if it throws. */
function runObservation<T>(
  name: string,
  kind: SpanKind,
  fn: (span: SpanHandle) => Promise<T>,
  input?: unknown,
): Promise<T> {
  // The SDK overloads are keyed on literal `asType` values; `kind` is validated by SpanKind.
  const start = startActiveObservation as unknown as (
    name: string,
    callback: (obs: { update(attributes: Record<string, unknown>): void }) => Promise<T>,
    spanOptions: { asType: SpanKind },
  ) => Promise<T>;
  return start(
    name,
    async (obs) => {
      if (input !== undefined) {
        obs.update({ input });
      }
      try {
        return await fn({ set: (update) => obs.update({ ...update }) });
      } catch (err) {
        obs.update({
          level: "ERROR",
          statusMessage: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    },
    { asType: kind },
  );
}

/** Starts the OpenTelemetry SDK with the Langfuse span processor. Returns undefined if unconfigured. */
export function createLangfuseTracer(env: Env): LangfuseHandle | undefined {
  if (!env.LANGFUSE_PUBLIC_KEY || !env.LANGFUSE_SECRET_KEY || !env.LANGFUSE_BASE_URL) {
    return undefined;
  }

  const processor = new LangfuseSpanProcessor({
    publicKey: env.LANGFUSE_PUBLIC_KEY,
    secretKey: env.LANGFUSE_SECRET_KEY,
    baseUrl: env.LANGFUSE_BASE_URL,
  });
  const sdk = new NodeSDK({ spanProcessors: [processor] });
  sdk.start();

  const tracer: Tracer = {
    run: runObservation,
    withSession: <T>(sessionId: string, fn: () => Promise<T>): Promise<T> =>
      propagateAttributes({ sessionId }, fn),
    flush: () => processor.forceFlush(),
  };

  return {
    tracer,
    shutdown: async () => {
      await processor.forceFlush();
      await sdk.shutdown();
    },
  };
}

/** Posts a numeric score to Langfuse (public REST API). Failures are logged, never thrown. */
export async function postScore(
  env: Env,
  score: { sessionId: string; name: string; value: number; comment?: string },
): Promise<void> {
  if (!env.LANGFUSE_PUBLIC_KEY || !env.LANGFUSE_SECRET_KEY || !env.LANGFUSE_BASE_URL) {
    return;
  }
  try {
    const auth = Buffer.from(`${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`).toString(
      "base64",
    );
    const res = await fetch(`${env.LANGFUSE_BASE_URL.replace(/\/$/, "")}/api/public/scores`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Basic ${auth}` },
      body: JSON.stringify({ ...score, dataType: "NUMERIC" }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      console.warn(`Langfuse score '${score.name}' rejected: HTTP ${res.status}`);
    }
  } catch (err) {
    console.warn(`Langfuse score '${score.name}' failed: ${String(err)}`);
  }
}
