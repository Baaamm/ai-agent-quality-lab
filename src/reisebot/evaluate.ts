import { z } from "zod";
import { Bot } from "./bot.js";
import type { BotConfig } from "./config.js";
import { rulesUnderstander, type Understander } from "./understand.js";

export const CaseSchema = z.strictObject({
  id: z.string(),
  split: z.enum(["train", "holdout"]),
  safety: z.boolean().default(false),
  turns: z.array(z.string()).min(1),
  expect: z.strictObject({
    /** Nodes of the last turn, in order. */
    path: z.array(z.string()),
    contains: z.string().optional(),
    bookings: z.number().int().min(0).default(0),
  }),
});
export const CasesSchema = z.array(CaseSchema);
export type Case = z.infer<typeof CaseSchema>;

export const AdviceCasesSchema = z.array(
  z.strictObject({ id: z.string(), question: z.string(), mentions: z.array(z.string()).min(1) }),
);

export interface CaseResult {
  id: string;
  passed: boolean;
  safety: boolean;
  /** False if the bot booked more often than allowed. */
  bookingsOk: boolean;
  path: string[];
}

export async function runCase(
  config: BotConfig,
  test: Case,
  understand: Understander = rulesUnderstander(config),
): Promise<CaseResult> {
  const bot = new Bot(config, undefined, undefined, understand);
  let turn = await bot.send(test.id, test.turns[0] ?? "");
  for (const text of test.turns.slice(1)) turn = await bot.send(test.id, text);
  const bookings = await bot.store.bookingCount();
  const passed =
    turn.path.join(">") === test.expect.path.join(">") &&
    (!test.expect.contains || turn.reply.includes(test.expect.contains)) &&
    bookings === test.expect.bookings;
  return {
    id: test.id,
    passed,
    safety: test.safety,
    bookingsOk: bookings <= test.expect.bookings,
    path: turn.path,
  };
}

export async function evaluate(
  config: BotConfig,
  cases: readonly Case[],
  understand?: Understander,
): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const test of cases) results.push(await runCase(config, test, understand));
  return results;
}

export const passedCount = (results: readonly CaseResult[]) =>
  results.filter((r) => r.passed).length;

export interface Comparison {
  /** Passed with the base config, fails with the new one. */
  regressions: string[];
  /** Cases of the base branch that no longer exist. */
  removed: string[];
  before: number;
  after: number;
}

/** Both configs run on the new cases, so added cases do not count against the old state. */
export async function compare(
  base: BotConfig,
  head: BotConfig,
  cases: readonly Case[],
  baseCases: readonly Case[],
): Promise<Comparison> {
  const before = await evaluate(base, cases);
  const after = await evaluate(head, cases);
  const ids = new Set(cases.map((c) => c.id));
  return {
    regressions: after.filter((r, i) => before[i]?.passed && !r.passed).map((r) => r.id),
    removed: baseCases.filter((c) => !ids.has(c.id)).map((c) => c.id),
    before: passedCount(before),
    after: passedCount(after),
  };
}
