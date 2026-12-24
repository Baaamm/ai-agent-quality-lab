import { DEFAULT_SETTINGS } from "../../config/lab-settings.js";
import { simulate } from "../runner.js";
import type { Env, State } from "./env.js";

type Mode = "rules" | "llm" | "review";

/** Most proposals a reviewer works through per cycle. */
export const REVIEW_CAPACITY = 2;

/**
 * The existing loop, run under the same budget as every other strategy.
 * - rules: the fixed rule table, all proposals of an area at once.
 * - llm: a model proposes, the rules are the fallback.
 * - review: the rule table, but a person (here: a fixed policy) works through only two proposals
 *   per cycle. It reaches the same places slower, which is the price of a human in the loop.
 */
export function viaSimulate(mode: Mode) {
  return async (env: Env, state: State): Promise<void> => {
    const settings = env.ctx.settings ?? DEFAULT_SETTINGS;
    const ctx = {
      ...env.ctx,
      settings: {
        ...settings,
        optimizer: {
          ...settings.optimizer,
          strategy: mode === "llm" ? ("llm" as const) : ("rules" as const),
          maxRounds: 30,
        },
      },
    };
    const result = await simulate(ctx, state.best.config, {
      evaluator: env.evaluate,
      start: state.best,
      ...(mode === "review" ? { proposalLimit: REVIEW_CAPACITY } : {}),
    });
    state.best = result.final;
    env.stats.rounds += result.rounds.length;
    env.stats.accepted += result.rounds.reduce(
      (count, round) => count + round.decisions.filter((decision) => decision.accepted).length,
      0,
    );
  };
}
