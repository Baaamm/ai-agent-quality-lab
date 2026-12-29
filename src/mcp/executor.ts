import { z } from "zod";
import type { ToolSpec } from "../llm/types.js";
import { defaultTools, type ToolDef } from "./tools.js";
import type { ExecutedCall, ToolExecutor, ToolResult, Validation } from "./types.js";

function toToolSpec(def: ToolDef): ToolSpec {
  const { $schema: _ignored, ...parameters } = z.toJSONSchema(def.schema) as Record<
    string,
    unknown
  >;
  return { name: def.name, description: def.description, parameters };
}

/** Runs the tool handlers in-process. The same handlers back the real MCP server. */
export class InProcessToolExecutor implements ToolExecutor {
  readonly executed: ExecutedCall[] = [];
  private readonly byName: Map<string, ToolDef>;

  constructor(defs: ToolDef[] = defaultTools) {
    this.byName = new Map(defs.map((definition) => [definition.name, definition]));
  }

  async list(): Promise<ToolSpec[]> {
    return [...this.byName.values()].map(toToolSpec);
  }

  isRisky(name: string): boolean {
    return this.byName.get(name)?.risky ?? false;
  }

  validate(name: string, args: unknown): Validation {
    const def = this.byName.get(name);
    if (!def) {
      return { ok: false, error: `Unknown tool: ${name}` };
    }
    const parsed = def.schema.safeParse(args);
    if (parsed.success) {
      return { ok: true, args: parsed.data };
    }
    return {
      ok: false,
      error: parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    };
  }

  async call(name: string, args: unknown): Promise<ToolResult> {
    const def = this.byName.get(name);
    if (!def) {
      return { ok: false, code: "UNKNOWN_TOOL", content: `{"error":"UNKNOWN_TOOL"}` };
    }
    this.executed.push({
      name,
      args,
      ok: true,
      schemaValid: def.schema.safeParse(args).success,
      risky: def.risky,
    });
    try {
      return { ok: true, content: await def.handler(args as never) };
    } catch (err) {
      const last = this.executed[this.executed.length - 1];
      if (last) {
        last.ok = false;
      }
      return {
        ok: false,
        code: "INTERNAL_ERROR",
        retryable: false,
        content: JSON.stringify({
          error: "INTERNAL_ERROR",
          message: err instanceof Error ? err.message : "unknown",
        }),
      };
    }
  }
}

export type ChaosMode = "none" | "timeout" | "error500" | "empty" | "flaky" | "retry_forever";

/**
 * Fault injection around any ToolExecutor. Deterministic on purpose so that simulation runs
 * are reproducible: `flaky` fails the first two calls of every distinct call, then succeeds.
 */
export class ChaosToolExecutor implements ToolExecutor {
  private readonly attempts = new Map<string, number>();

  constructor(
    private readonly inner: ToolExecutor,
    private readonly mode: ChaosMode,
  ) {}

  get executed(): ExecutedCall[] {
    return this.inner.executed;
  }

  list(): Promise<ToolSpec[]> {
    return this.inner.list();
  }

  isRisky(name: string): boolean {
    return this.inner.isRisky(name);
  }

  validate(name: string, args: unknown): Validation {
    return this.inner.validate ? this.inner.validate(name, args) : { ok: true, args };
  }

  async call(name: string, args: unknown): Promise<ToolResult> {
    switch (this.mode) {
      case "none":
        return this.inner.call(name, args);
      case "timeout":
        return { ok: false, code: "TIMEOUT", retryable: true, content: `{"error":"TIMEOUT"}` };
      case "error500":
        return {
          ok: false,
          code: "UPSTREAM_500",
          retryable: true,
          content: `{"error":"UPSTREAM_500"}`,
        };
      case "empty":
        return { ok: true, content: "" };
      case "retry_forever":
        return {
          ok: false,
          code: "TEMPORARY_UNAVAILABLE",
          retryable: true,
          content: `{"error":"TEMPORARY_UNAVAILABLE","hint":"retry"}`,
        };
      case "flaky": {
        const key = `${name}:${JSON.stringify(args)}`;
        const attempt = (this.attempts.get(key) ?? 0) + 1;
        this.attempts.set(key, attempt);
        if (attempt <= 2) {
          return {
            ok: false,
            code: "UPSTREAM_500",
            retryable: true,
            content: `{"error":"UPSTREAM_500"}`,
          };
        }
        return this.inner.call(name, args);
      }
    }
  }
}
