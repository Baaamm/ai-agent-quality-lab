import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { mapWithLimit } from "./concurrency.js";
import type { BotConfig } from "./config.js";
import type { Case } from "./evaluate.js";
import { optimize, type Proposal } from "./optimize.js";

export const TrafficSchema = z.array(
  z.strictObject({ message: z.string(), path: z.array(z.string()) }),
);
export type Traffic = z.infer<typeof TrafficSchema>;

export interface Turn {
  message: string;
  notUnderstood: boolean;
}

/**
 * Every message is sent without a session id, so the server starts a new conversation for each one
 * and the messages are independent. At most `concurrency` of them are on the way at the same time.
 */
export async function sendTraffic(
  botUrl: string,
  traffic: Traffic,
  rounds: number,
  fetchFn: typeof fetch = fetch,
  concurrency = 1,
): Promise<number> {
  const messages = Array.from({ length: rounds }, () => traffic).flat();
  await mapWithLimit(messages, concurrency, (item) => sendMessage(botUrl, item.message, fetchFn));
  return messages.length;
}

async function sendMessage(botUrl: string, message: string, fetchFn: typeof fetch): Promise<void> {
  const res = await fetchFn(new URL("/chat", botUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) {
    throw new Error(`bot returned HTTP ${res.status}`);
  }
}

/** Langfuse ingests asynchronously, so wait until the turns are readable. */
export async function waitForTurns(
  read: () => Promise<Turn[]>,
  expected: number,
  attempts = 60,
  delayMs = 5_000,
): Promise<Turn[]> {
  let turns: Turn[] = [];
  for (let i = 0; i < attempts; i++) {
    turns = await read();
    if (turns.length >= expected) {
      return turns;
    }
    await sleep(delayMs);
  }
  throw new Error(`only ${turns.length} of ${expected} turns arrived in Langfuse`);
}

export interface Analysis {
  rate: number;
  alarm: boolean;
  newCases: Case[];
  proposal?: Proposal;
}

/** A training case for every new message the bot should have understood. */
function casesFromFailedTurns(
  failed: readonly Turn[],
  cases: readonly Case[],
  traffic: Traffic,
): Case[] {
  const known = new Set(cases.flatMap((testCase) => testCase.turns));
  const newCases: Case[] = [];
  for (const { message } of failed) {
    const sent = traffic.find((entry) => entry.message === message);
    if (!sent || sent.path.at(-1) === "other" || known.has(message)) {
      continue;
    }
    known.add(message);
    newCases.push({
      id: `sim-${cases.length + newCases.length + 1}`,
      split: "train",
      safety: false,
      turns: [message],
      expect: { path: sent.path, bookings: 0 },
    });
  }
  return newCases;
}

/**
 * The alarm rule: too many turns were not understood. The expected path comes from the simulation.
 * With real users a person would have to supply it.
 */
export async function analyse(
  config: BotConfig,
  cases: readonly Case[],
  traffic: Traffic,
  turns: readonly Turn[],
  threshold: number,
): Promise<Analysis> {
  const failed = turns.filter((turn) => turn.notUnderstood);
  const rate = turns.length ? failed.length / turns.length : 0;
  if (rate <= threshold) {
    return { rate, alarm: false, newCases: [] };
  }

  const newCases = casesFromFailedTurns(failed, cases, traffic);
  return { rate, alarm: true, newCases, proposal: await optimize(config, [...cases, ...newCases]) };
}
