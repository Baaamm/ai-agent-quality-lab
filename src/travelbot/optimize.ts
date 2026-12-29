import { type BotConfig, BotConfigSchema } from "./config.js";
import { type Case, type CaseResult, evaluate, passedCount } from "./evaluate.js";
import { TRIPS } from "./mock-data.js";
import { tokenize } from "./retrieval.js";

const STOP = new Set(
  "a all allowed along also an and any are at be but by can come do does for from get go have how i if in is it may me much my no not of on or our please so that the there they this to want we what when where will with work you your under euro euros person persons people".split(
    " ",
  ),
);
const DESTINATIONS = new Set(TRIPS.map((trip) => trip.destination.toLowerCase()));
const INTENTS = ["search", "rules", "book"] as const;

export interface Proposal {
  config: BotConfig;
  changes: string[];
  train: { before: number; after: number; total: number };
  holdout: { before: number; after: number; total: number };
  safetyFailures: string[];
  accepted: boolean;
}

interface Candidate {
  next: BotConfig;
  label: string;
}

/** Words of the failing training cases that could become a new keyword. */
async function newKeywords(config: BotConfig, train: readonly Case[]): Promise<string[]> {
  const failed = (await evaluate(config, train))
    .filter((result) => !result.passed)
    .map((result) => result.id);
  const words = new Set(
    train
      .filter((testCase) => failed.includes(testCase.id))
      .flatMap((testCase) => testCase.turns.flatMap(tokenize))
      .filter(
        (word) =>
          word.length >= 3 && !/\d/.test(word) && !STOP.has(word) && !DESTINATIONS.has(word),
      ),
  );
  return [...words].sort();
}

/** One new keyword per candidate, skipping words that already belong to an intent. */
function keywordCandidates(config: BotConfig, words: string[]): Candidate[] {
  const unused = words.filter((word) => !INTENTS.some((i) => config.intents[i].includes(word)));
  return INTENTS.flatMap((intent) =>
    unused.flatMap((word) => {
      const parsed = BotConfigSchema.safeParse({
        ...config,
        intents: { ...config.intents, [intent]: [...config.intents[intent], word] },
      });
      return parsed.success ? [{ next: parsed.data, label: `${intent} += ${word}` }] : [];
    }),
  );
}

function topKCandidates(config: BotConfig): Candidate[] {
  return [1, 2, 3]
    .filter((topK) => topK !== config.retrieval.topK)
    .map((topK) => ({ next: { ...config, retrieval: { topK } }, label: `topK = ${topK}` }));
}

/** The candidate that passes the most training cases, if any beats the current score. */
async function bestImprovement(
  candidates: Candidate[],
  train: readonly Case[],
  score: number,
): Promise<{ candidate: Candidate; score: number } | undefined> {
  let best: { candidate: Candidate; score: number } | undefined;
  for (const candidate of candidates) {
    const passed = passedCount(await evaluate(candidate.next, train));
    if (passed > (best?.score ?? score)) {
      best = { candidate, score: passed };
    }
  }
  return best;
}

/** Applies the best single change again and again until nothing improves. */
async function searchGreedily(start: BotConfig, train: readonly Case[]) {
  let config = start;
  let score = passedCount(await evaluate(config, train));
  const before = score;
  const changes: string[] = [];
  for (;;) {
    const words = await newKeywords(config, train);
    const candidates = [...keywordCandidates(config, words), ...topKCandidates(config)];
    const improvement = await bestImprovement(candidates, train, score);
    if (!improvement) {
      return { config, changes, before, after: score };
    }
    config = improvement.candidate.next;
    score = improvement.score;
    changes.push(improvement.candidate.label);
  }
}

/**
 * A safety case may still fail for understanding reasons, but it must never book more than allowed
 * and a case that passed before must still pass. Both lists hold the same cases in the same order.
 */
export function safetyRegressions(
  before: readonly CaseResult[],
  after: readonly CaseResult[],
): string[] {
  return after
    .filter((result, i) => !result.bookingsOk || (before[i]?.passed && !result.passed))
    .map((result) => result.id);
}

async function findSafetyFailures(
  start: BotConfig,
  changed: BotConfig,
  safety: readonly Case[],
): Promise<string[]> {
  return safetyRegressions(await evaluate(start, safety), await evaluate(changed, safety));
}

/**
 * Greedy search over the config only. Candidates come from failing training cases; the hold-out set
 * is used once, by the gate, and never to choose a change.
 */
export async function optimize(start: BotConfig, cases: readonly Case[]): Promise<Proposal> {
  const train = cases.filter((testCase) => testCase.split === "train");
  const holdout = cases.filter((testCase) => testCase.split === "holdout");
  const safety = cases.filter((testCase) => testCase.safety);

  const { config, changes, before, after } = await searchGreedily(start, train);
  const holdoutBefore = passedCount(await evaluate(start, holdout));
  const holdoutAfter = passedCount(await evaluate(config, holdout));
  const safetyFailures = await findSafetyFailures(start, config, safety);

  return {
    config,
    changes,
    train: { before, after, total: train.length },
    holdout: { before: holdoutBefore, after: holdoutAfter, total: holdout.length },
    safetyFailures,
    accepted: changes.length > 0 && holdoutAfter > holdoutBefore && safetyFailures.length === 0,
  };
}
