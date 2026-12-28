import type { Proposal, Question, TrainingLabel, VoteSource, Votes } from "./types.js";

/** Voters in the order that decides a disagreement: a written label beats the model, the model beats the rules. */
const PRIORITY: readonly VoteSource[] = ["seed", "model", "rules"];

/** A voter returns undefined when it has no opinion, for example when the model is not reachable. */
export type Voter = (text: string) => Promise<TrainingLabel | undefined>;

export function proposeLabel(text: string, votes: Votes): Proposal {
  const cast = PRIORITY.flatMap((source) => {
    const vote = votes[source];
    return vote ? [vote] : [];
  });
  const [label] = cast;
  if (!label) {
    throw new Error(`Nobody voted on "${text}"`);
  }
  const twoOrMoreAgree = cast.length >= 2 && cast.every((vote) => vote === label);
  return { text, votes, label, status: twoOrMoreAgree ? "auto" : "review" };
}

async function collectVotes(
  question: Question,
  voters: Partial<Record<Exclude<VoteSource, "seed">, Voter>>,
): Promise<Votes> {
  const votes: Votes = {};
  if (question.label) {
    votes.seed = question.label;
  }
  for (const source of ["rules", "model"] as const) {
    const vote = await voters[source]?.(question.text);
    if (vote) {
      votes[source] = vote;
    }
  }
  return votes;
}

export async function proposeLabels(
  questions: readonly Question[],
  voters: Partial<Record<Exclude<VoteSource, "seed">, Voter>>,
): Promise<Proposal[]> {
  const proposals: Proposal[] = [];
  for (const question of questions) {
    proposals.push(proposeLabel(question.text, await collectVotes(question, voters)));
  }
  return proposals;
}

export function describeVotes(votes: Votes): string {
  return PRIORITY.filter((source) => votes[source])
    .map((source) => `${source}=${votes[source]}`)
    .join(", ");
}
