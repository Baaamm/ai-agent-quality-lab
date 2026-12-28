import type { BotConfig } from "../travelbot/config.js";
import {
  classifyWithOllama,
  type OllamaTarget,
  rulesUnderstander,
} from "../travelbot/understand.js";
import type { Voter } from "./propose.js";
import { isTrainingLabel } from "./types.js";

/** The keyword rules of the travel bot vote like the bot would classify. */
export function rulesVoter(config: BotConfig): Voter {
  const understand = rulesUnderstander(config);
  return async (text) => {
    const { intent } = await understand(text);
    return isTrainingLabel(intent) ? intent : undefined;
  };
}

/** A model that cannot be reached gives no vote, so a broken setup never counts as agreement. */
export function modelVoter(target: OllamaTarget, fetchFn: typeof fetch = fetch): Voter {
  return async (text) => {
    try {
      return await classifyWithOllama(target, text, fetchFn);
    } catch (error) {
      console.warn(`model gave no vote: ${error instanceof Error ? error.message : error}`);
      return undefined;
    }
  };
}
