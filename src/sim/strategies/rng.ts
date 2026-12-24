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
export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lowest, highest) => lowest + Math.floor(next() * (highest - lowest + 1)),
    gauss: () => {
      const uniform = Math.max(next(), 1e-12);
      return Math.sqrt(-2 * Math.log(uniform)) * Math.cos(2 * Math.PI * next());
    },
    pick: (items) => {
      if (items.length === 0) {
        throw new Error("pick from an empty list");
      }
      return items[Math.floor(next() * items.length)] as (typeof items)[number];
    },
    weighted: (weights) => {
      const total = weights.reduce((sum, weight) => sum + weight, 0);
      let remaining = next() * total;
      for (let i = 0; i < weights.length; i++) {
        remaining -= weights[i] as number;
        if (remaining < 0) {
          return i;
        }
      }
      return weights.length - 1;
    },
    chance: (probability) => next() < probability,
  };
}
