import { getActiveTraceId } from "@langfuse/tracing";
import type { Tracer } from "../obs/tracer.js";
import type { Turn } from "./bot.js";
import { type LangfuseApi, SPAN, sendScore } from "./langfuse.js";

/** Whatever answers one message of a session: the bot itself or a queue in front of workers. */
export interface TurnHandler {
  send(sessionId: string, message: string): Promise<Turn>;
}

/** Marks in Langfuse whether the bot understood the message. */
function reportScore(scores: LangfuseApi | undefined, path: string[]): void {
  const traceId = getActiveTraceId();
  if (!scores || !traceId) {
    return;
  }
  // Not awaited: a slow or missing Langfuse must not delay the customer.
  sendScore(scores, traceId, path.includes("other") ? 1 : 0).catch((error: unknown) =>
    console.warn(String(error)),
  );
}

/** With a tracer, every turn is recorded in Langfuse under its session. */
export function withTracing(
  handler: TurnHandler,
  tracer?: Tracer,
  scores?: LangfuseApi,
): TurnHandler {
  if (!tracer) {
    return handler;
  }
  return {
    send: (sessionId, message) =>
      tracer.withSession(sessionId, () =>
        tracer.run(
          SPAN,
          "chain",
          async (span) => {
            const turn = await handler.send(sessionId, message);
            span.set({ output: turn.reply, metadata: { path: turn.path } });
            reportScore(scores, turn.path);
            return turn;
          },
          message,
        ),
      ),
  };
}
