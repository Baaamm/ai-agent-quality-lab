import { mapWithLimit } from "../travelbot/concurrency.js";
import { systemPrompt } from "../travelbot/prompt.js";
import { classifyWithOllama, type OllamaIntent } from "../travelbot/understand.js";

export interface LocalModel {
  baseUrl: string;
  name: string;
}

/**
 * Asks the local model for every message, with the same request the bot sends. A failed call is
 * logged and gives null. If every call fails the setup is broken, so this throws.
 */
export async function classifyAll(
  model: LocalModel,
  instructions: string,
  texts: readonly string[],
  concurrency = 1,
  fetchFn: typeof fetch = fetch,
): Promise<(OllamaIntent | null)[]> {
  const target = { baseUrl: model.baseUrl, model: model.name, system: systemPrompt(instructions) };
  let lastError: unknown;
  const answers = await mapWithLimit(texts, concurrency, async (text) => {
    try {
      return await classifyWithOllama(target, text, fetchFn);
    } catch (error) {
      lastError = error;
      console.warn(`model gave no answer: ${String(error)}`);
      return null;
    }
  });
  if (texts.length > 0 && answers.every((answer) => answer === null)) {
    throw new Error(`the model answered no message: ${String(lastError)}`);
  }
  return answers;
}
