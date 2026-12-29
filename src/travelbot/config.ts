import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  DEFAULT_INSTRUCTIONS,
  MAX_INSTRUCTIONS_LENGTH,
  MIN_INSTRUCTIONS_LENGTH,
} from "./prompt.js";

const keywords = z.array(z.string().min(2).max(40)).max(60);

/** Everything an optimizer is allowed to change lives here: words, instructions, retrieval. */
export const BotConfigSchema = z.strictObject({
  model: z.strictObject({
    provider: z.enum(["rules", "ollama", "groq"]),
    name: z.string().default(""),
    baseUrl: z.string().default("http://localhost:11434"),
  }),
  intents: z.strictObject({ search: keywords, rules: keywords, book: keywords }),
  retrieval: z.strictObject({ topK: z.number().int().min(1).max(5) }),
  /** What the Ollama model is told about the intents. Groq keeps the built-in text. */
  ollamaInstructions: z
    .string()
    .min(MIN_INSTRUCTIONS_LENGTH)
    .max(MAX_INSTRUCTIONS_LENGTH)
    .default(DEFAULT_INSTRUCTIONS),
});

export type BotConfig = z.infer<typeof BotConfigSchema>;

export const DEFAULT_CONFIG_PATH = "data/travelbot/config.json";

/** Environment variables may switch the model, so the committed file can stay on "rules". */
export function loadConfig(
  path = process.env.TRAVELBOT_CONFIG ?? DEFAULT_CONFIG_PATH,
  env: NodeJS.ProcessEnv = process.env,
): BotConfig {
  const config = BotConfigSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const provider = env.TRAVELBOT_PROVIDER || config.model.provider;
  // The API key is not part of the config: it is read from GROQ_API_KEY where the call is made.
  const model =
    provider === "groq"
      ? {
          provider,
          name: env.GROQ_MODEL || "qwen/qwen3.8-27b",
          baseUrl: env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
        }
      : {
          provider,
          name: env.OLLAMA_MODEL || config.model.name,
          baseUrl: env.OLLAMA_BASE_URL || config.model.baseUrl,
        };
  return BotConfigSchema.parse({ ...config, model });
}
