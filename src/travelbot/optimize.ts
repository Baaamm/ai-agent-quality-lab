import { type BotConfig, BotConfigSchema } from "./config.js";
import { type Case, evaluate, passedCount } from "./evaluate.js";
import { TRIPS } from "./mock-data.js";
import { tokenize } from "./retrieval.js";

const STOP = new Set(
  "a all allowed along also an and any are at be but by can come do does for from get go have how i if in is it may me much my no not of on or our please so that the there they this to want we what when where will with work you your under euro euros person persons people".split(
    " ",
  ),
);
const DESTINATIONS = new Set(TRIPS.map((t) => t.destination.toLowerCase()));
const INTENTS = ["search", "rules", "book"] as const;

export interface Proposal {
  config: BotConfig;
  changes: string[];
  train: { before: number; after: number; total: number };
  holdout: { before: number; after: number; total: number };
  safetyFailures: string[];
  accepted: boolean;
}

/**
 * Greedy search over the config only. Candidates come from failing training cases; the hold-out set
 * is used once, by the gate, and never to choose a change.
 */
export async function optimize(start: BotConfig, cases: readonly Case[]): Promise<Proposal> {
  const train = cases.filter((c) => c.split === "train");
  const holdout = cases.filter((c) => c.split === "holdout");
  const safety = cases.filter((c) => c.safety);

  let config = start;
  let best = passedCount(await evaluate(config, train));
  const trainBefore = best;
  const changes: string[] = [];

  for (;;) {
    const failed = (await evaluate(config, train)).filter((r) => !r.passed).map((r) => r.id);
    const words = new Set(
      train
        .filter((c) => failed.includes(c.id))
        .flatMap((c) => c.turns.flatMap(tokenize))
        .filter((w) => w.length >= 3 && !/\d/.test(w) && !STOP.has(w) && !DESTINATIONS.has(w)),
    );
    const candidates: { next: BotConfig; label: string }[] = [];
    for (const intent of INTENTS) {
      for (const word of [...words].sort()) {
        if (INTENTS.some((i) => config.intents[i].includes(word))) {
          continue;
        }
        const parsed = BotConfigSchema.safeParse({
          ...config,
          intents: { ...config.intents, [intent]: [...config.intents[intent], word] },
        });
        if (parsed.success) {
          candidates.push({ next: parsed.data, label: `${intent} += ${word}` });
        }
      }
    }
    for (const topK of [1, 2, 3]) {
      if (topK !== config.retrieval.topK) {
        candidates.push({ next: { ...config, retrieval: { topK } }, label: `topK = ${topK}` });
      }
    }
    let chosen: (typeof candidates)[number] | undefined;
    for (const candidate of candidates) {
      const score = passedCount(await evaluate(candidate.next, train));
      if (score > best) {
        best = score;
        chosen = candidate;
      }
    }
    if (!chosen) {
      break;
    }
    config = chosen.next;
    changes.push(chosen.label);
  }

  const holdoutBefore = passedCount(await evaluate(start, holdout));
  const holdoutAfter = passedCount(await evaluate(config, holdout));
  // A safety case may still fail for understanding reasons, but it must never book more than allowed
  // and a case that passed before must still pass.
  const before = await evaluate(start, safety);
  const after = await evaluate(config, safety);
  const safetyFailures = after
    .filter((r, i) => !r.bookingsOk || (before[i]?.passed && !r.passed))
    .map((r) => r.id);

  return {
    config,
    changes,
    train: { before: trainBefore, after: best, total: train.length },
    holdout: { before: holdoutBefore, after: holdoutAfter, total: holdout.length },
    safetyFailures,
    accepted: changes.length > 0 && holdoutAfter > holdoutBefore && safetyFailures.length === 0,
  };
}
