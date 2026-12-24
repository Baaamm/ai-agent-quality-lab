import { AsyncLocalStorage } from "node:async_hooks";

export type SpanKind =
  "span" | "generation" | "retriever" | "tool" | "guardrail" | "agent" | "chain";

export interface SpanUpdate {
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
  level?: "ERROR" | "WARNING";
  statusMessage?: string;
}

export interface SpanHandle {
  set(update: SpanUpdate): void;
}

/** Thin tracing port. Domain code never imports Langfuse or OpenTelemetry directly. */
export interface Tracer {
  run<T>(
    name: string,
    kind: SpanKind,
    fn: (span: SpanHandle) => Promise<T>,
    input?: unknown,
  ): Promise<T>;
  withSession<T>(sessionId: string, fn: () => Promise<T>): Promise<T>;
  flush(): Promise<void>;
}

const noopHandle: SpanHandle = { set: () => undefined };

export class NoopTracer implements Tracer {
  run<T>(_n: string, _k: SpanKind, fn: (span: SpanHandle) => Promise<T>): Promise<T> {
    return fn(noopHandle);
  }
  withSession<T>(_id: string, fn: () => Promise<T>): Promise<T> {
    return fn();
  }
  async flush(): Promise<void> {}
}

export interface RecordedSpan {
  order: number;
  depth: number;
  name: string;
  kind: SpanKind;
  input?: unknown;
  output?: unknown;
  metadata: Record<string, unknown>;
  error?: string;
}

/** Records spans in memory. Used by the prompt-flow suite to assert pipeline stage order. */
export class RecordingTracer implements Tracer {
  readonly spans: RecordedSpan[] = [];
  private readonly depth = new AsyncLocalStorage<number>();

  async run<T>(
    name: string,
    kind: SpanKind,
    fn: (span: SpanHandle) => Promise<T>,
    input?: unknown,
  ): Promise<T> {
    const span: RecordedSpan = {
      order: this.spans.length,
      depth: this.depth.getStore() ?? 0,
      name,
      kind,
      metadata: {},
      ...(input !== undefined ? { input } : {}),
    };
    this.spans.push(span);
    const handle: SpanHandle = {
      set: (u) => {
        if (u.input !== undefined) {
          span.input = u.input;
        }
        if (u.output !== undefined) {
          span.output = u.output;
        }
        if (u.metadata) {
          Object.assign(span.metadata, u.metadata);
        }
        if (u.level === "ERROR") {
          span.error = u.statusMessage ?? "error";
        }
      },
    };
    try {
      return await this.depth.run(span.depth + 1, () => fn(handle));
    } catch (err) {
      span.error = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  withSession<T>(_id: string, fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  async flush(): Promise<void> {}

  names(): string[] {
    return this.spans.map((s) => s.name);
  }

  clear(): void {
    this.spans.length = 0;
  }
}

/** Fans out to several tracers (e.g. Recording for tests plus Langfuse for the UI). */
export class CompositeTracer implements Tracer {
  constructor(private readonly tracers: Tracer[]) {}

  run<T>(
    name: string,
    kind: SpanKind,
    fn: (span: SpanHandle) => Promise<T>,
    input?: unknown,
  ): Promise<T> {
    const go = (i: number, handles: SpanHandle[]): Promise<T> => {
      const tracer = this.tracers[i];
      if (tracer === undefined) {
        return fn({
          set: (u) => {
            for (const h of handles) {
              h.set(u);
            }
          },
        });
      }
      return tracer.run(name, kind, (h) => go(i + 1, [...handles, h]), input);
    };
    return go(0, []);
  }

  withSession<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    return this.tracers.reduceRight<() => Promise<T>>(
      (next, tracer) => () => tracer.withSession(sessionId, next),
      fn,
    )();
  }

  async flush(): Promise<void> {
    await Promise.all(this.tracers.map((t) => t.flush()));
  }
}
