import { z } from "zod";

const optionalString = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value === "" ? undefined : value));

const schema = z.object({
  LLM_BASE_URL: z.string().default("http://localhost:11434/v1"),
  LLM_API_KEY: optionalString,
  LLM_MODEL: z.string().default("llama3.2:3b"),
  JUDGE_MODEL: z.string().default("qwen2.5:7b-instruct"),
  /** Model that proposes changes in optimizer.strategy "llm". Default: JUDGE_MODEL. */
  OPTIMIZER_MODEL: optionalString,
  EMBED_MODEL: z.string().default("nomic-embed-text"),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),

  QDRANT_URL: z.string().default("http://localhost:6333"),
  QDRANT_COLLECTION: z.string().default("handbook"),
  AGE_DATABASE_URL: z.string().default("postgresql://age:age@localhost:5455/graph"),

  LANGFUSE_BASE_URL: optionalString,
  LANGFUSE_PUBLIC_KEY: optionalString,
  LANGFUSE_SECRET_KEY: optionalString,

  DEEPEVAL_URL: optionalString,

  /** Price per 1000 tokens for the cost estimate of the performance suite. 0 for local models. */
  COST_PER_1K_TOKENS: z.coerce.number().min(0).default(0),

  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    throw new Error(`Invalid environment: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
