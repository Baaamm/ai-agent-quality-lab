/** Small seeded random number generator, so every strategy run can be repeated exactly. */
export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Integer in [lo, hi]. */
  int(lowest: number, highest: number): number;
  /** Standard normal. */
  gauss(): number;
  pick<T>(items: readonly T[]): T;
  /** Index drawn with probability proportional to its weight. */
  weighted(weights: readonly number[]): number;
  chance(probability: number): boolean;
}

/** mulberry32: 32 bits of state, good enough for search and noise, not for security. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Box-Muller transform of two uniform numbers. */
function standardNormal(next: () => number): number {
  const uniform = Math.max(next(), 1e-12);
  return Math.sqrt(-2 * Math.log(uniform)) * Math.cos(2 * Math.PI * next());
}

function weightedIndex(next: () => number, weights: readonly number[]): number {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let remaining = next() * total;
  for (let index = 0; index < weights.length; index++) {
    remaining -= weights[index] as number;
    if (remaining < 0) {
      return index;
    }
  }
  return weights.length - 1;
}

export function createRng(seed: number): Rng {
  const next = mulberry32(seed);
  return {
    next,
    int: (lowest, highest) => lowest + Math.floor(next() * (highest - lowest + 1)),
    gauss: () => standardNormal(next),
    pick: (items) => {
      if (items.length === 0) {
        throw new Error("pick from an empty list");
      }
      return items[Math.floor(next() * items.length)] as (typeof items)[number];
    },
    weighted: (weights) => weightedIndex(next, weights),
    chance: (probability) => next() < probability,
  };
}
