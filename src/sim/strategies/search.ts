import { augmentGolden } from "../../eval/suites/goldenquality.js";
import { keyOf, tryAccept } from "./common.js";
import type { Env, State } from "./env.js";
import { type Dim, SPACE, turn } from "./search-space.js";

const CANDIDATE_ATTEMPTS = 60;
/** Chance to turn one knob, and to turn at most two. Otherwise three are turned. */
const ONE_KNOB = 0.6;
const UP_TO_TWO_KNOBS = 0.9;
/** How fast the adaptive search learns, and the limits of a knob's weight. */
const WEIGHT_GROWTH = 1.6;
const WEIGHT_DECAY = 0.92;
const MAX_WEIGHT = 8;
const MIN_WEIGHT = 0.25;

type Candidate = {
  config: State["best"]["config"];
  golden: State["best"]["golden"];
  /** Indexes of the knobs that were turned. */
  dims: number[];
};

interface Search {
  env: Env;
  state: State;
  /** How likely each knob is picked. */
  weights: number[];
  /** Keys of the configurations that were tried. */
  seen: Set<string>;
}

/** Picks one to three different knobs, by weight. */
function drawDims({ env: { rng }, weights }: Search): number[] {
  const roll = rng.next();
  const count = roll < ONE_KNOB ? 1 : roll < UP_TO_TWO_KNOBS ? 2 : 3;
  const pool = weights.map((weight, index) => ({ weight, index }));
  const picked: number[] = [];
  while (picked.length < count && pool.length > 0) {
    const at = rng.weighted(pool.map((entry) => entry.weight));
    picked.push((pool.splice(at, 1)[0] as { index: number }).index);
  }
  return picked;
}

/** Turns the drawn knobs of the best configuration. Knobs that cannot move are skipped. */
function turnKnobs({ env, state }: Search, dims: number[]): Candidate {
  const { rng, ctx } = env;
  let { config, golden } = state.best;
  const touched: number[] = [];
  for (const index of dims) {
    const dim = SPACE[index] as Dim;
    if (dim.kind === "golden") {
      if (golden.length > ctx.data.golden.length) {
        continue;
      }
      golden = [...golden, ...augmentGolden(ctx.corpus.docs, golden, ctx.data.rejectedQuestions)];
    } else {
      const next = turn(dim, config, rng);
      if (next === undefined) {
        continue;
      }
      config = next;
    }
    touched.push(index);
  }
  return { config, golden, dims: touched };
}

/** A changed configuration that has not been tried yet. */
function newCandidate(search: Search): Candidate | undefined {
  for (let attempt = 0; attempt < CANDIDATE_ATTEMPTS; attempt++) {
    const candidate = turnKnobs(search, drawDims(search));
    if (candidate.dims.length === 0) {
      continue;
    }
    const key = keyOf(candidate.config, candidate.golden);
    if (!search.seen.has(key)) {
      search.seen.add(key);
      return candidate;
    }
  }
  return undefined;
}

/** Knobs that helped are picked more often from now on, the others less. */
function learn({ weights }: Search, dims: number[], helped: boolean): void {
  for (const index of dims) {
    const weight = weights[index] as number;
    weights[index] = helped
      ? Math.min(MAX_WEIGHT, weight * WEIGHT_GROWTH)
      : Math.max(MIN_WEIGHT, weight * WEIGHT_DECAY);
  }
}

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
    const search: Search = {
      env,
      state,
      weights: SPACE.map(() => 1),
      seen: new Set([keyOf(state.best.config, state.best.golden)]),
    };

    while (env.left() > 0) {
      const next = newCandidate(search);
      if (next === undefined) {
        return;
      }
      const { ok } = await tryAccept(env, state, "search", next.config, next.golden);
      env.stats.rounds += 1;
      if (adaptive) {
        learn(search, next.dims, ok);
      }
    }
  };
}
