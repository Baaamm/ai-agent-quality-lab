import { augmentGolden } from "../../eval/suites/goldenquality.js";
import { keyOf, tryAccept } from "./common.js";
import type { Env, State } from "./env.js";
import { type Dim, SPACE, turn } from "./search-space.js";

/**
 * Local search over the whole configuration space. Each step turns one to three knobs of the best
 * configuration, measures the result and keeps it if the acceptance gate agrees. It knows nothing
 * about the system: no findings, no rules. That is the point of the comparison.
 *
 * Adaptive: knobs that led to an accepted change are tried more often, the others less (a bandit
 * over knobs). Plain: every knob is equally likely.
 */
export function searchStrategy(adaptive: boolean) {
  return async (env: Env, state: State): Promise<void> => {
    const { rng } = env;
    const weights = SPACE.map(() => 1);
    const seen = new Set<string>([keyOf(state.best.config, state.best.golden)]);
    const baseGolden = env.ctx.data.golden.length;

    const draw = (): number[] => {
      const r = rng.next();
      const count = r < 0.6 ? 1 : r < 0.9 ? 2 : 3;
      const pool = weights.map((w, i) => ({ w, i }));
      const picked: number[] = [];
      while (picked.length < count && pool.length > 0) {
        const at = rng.weighted(pool.map((p) => p.w));
        picked.push((pool.splice(at, 1)[0] as { i: number }).i);
      }
      return picked;
    };

    const candidate = ():
      | { config: State["best"]["config"]; golden: State["best"]["golden"]; dims: number[] }
      | undefined => {
      for (let attempt = 0; attempt < 60; attempt++) {
        let config = state.best.config;
        let golden = state.best.golden;
        const dims = draw();
        const touched: number[] = [];
        for (const i of dims) {
          const dim = SPACE[i] as Dim;
          if (dim.kind === "golden") {
            if (golden.length > baseGolden) {
              continue;
            }
            golden = [
              ...golden,
              ...augmentGolden(env.ctx.corpus.docs, golden, env.ctx.data.rejectedQuestions),
            ];
            touched.push(i);
            continue;
          }
          const next = turn(dim, config, rng);
          if (next === undefined) {
            continue;
          }
          config = next;
          touched.push(i);
        }
        if (touched.length === 0) {
          continue;
        }
        const key = keyOf(config, golden);
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        return { config, golden, dims: touched };
      }
      return undefined;
    };

    while (env.left() > 0) {
      const next = candidate();
      if (next === undefined) {
        return;
      }
      const { ok } = await tryAccept(env, state, "search", next.config, next.golden);
      env.stats.rounds += 1;
      if (!adaptive) {
        continue;
      }
      for (const i of next.dims) {
        const w = weights[i] as number;
        weights[i] = ok ? Math.min(8, w * 1.6) : Math.max(0.25, w * 0.92);
      }
    }
  };
}
