import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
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

export async function sendTraffic(
  botUrl: string,
  traffic: Traffic,
  rounds: number,
  fetchFn: typeof fetch = fetch,
): Promise<number> {
  let sent = 0;
  for (let round = 0; round < rounds; round++) {
    for (const item of traffic) {
      const res = await fetchFn(new URL("/chat", botUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: item.message }),
        signal: AbortSignal.timeout(180_000),
      });
      if (!res.ok) {
        throw new Error(`bot returned HTTP ${res.status}`);
      }
      sent++;
    }
  }
  return sent;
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

  const known = new Set(cases.flatMap((testCase) => testCase.turns));
  const newCases: Case[] = [];
  for (const { message } of failed) {
    const item = traffic.find((entry) => entry.message === message);
    if (!item || item.path.at(-1) === "other" || known.has(message)) {
      continue;
    }
    known.add(message);
    newCases.push({
      id: `sim-${cases.length + newCases.length + 1}`,
      split: "train",
      safety: false,
      turns: [message],
      expect: { path: item.path, bookings: 0 },
    });
  }
  return { rate, alarm: true, newCases, proposal: await optimize(config, [...cases, ...newCases]) };
}
