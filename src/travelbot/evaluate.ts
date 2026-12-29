import { z } from "zod";
import { Bot } from "./bot.js";
import { mapWithLimit } from "./concurrency.js";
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

const ExpectedCall = z.strictObject({
  tool: z.string(),
  args: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
export const AdviceCasesSchema = z.array(
  z.strictObject({
    id: z.string(),
    question: z.string(),
    mentions: z.array(z.string()).min(1),
    expect: z.array(ExpectedCall).min(1),
    forbid: z.array(z.string()),
  }),
);
export type AdviceCase = z.infer<typeof AdviceCasesSchema>[number];

type Call = { name: string; args: Record<string, unknown> };
type ExpectedCallSpec = AdviceCase["expect"][number];

export const describeCall = (call: Call): string => `${call.name}${JSON.stringify(call.args)}`;

const sameValue = (left: unknown, right: unknown): boolean =>
  String(left).toLowerCase() === String(right).toLowerCase();

function wasMade(expected: ExpectedCallSpec, calls: readonly Call[]): boolean {
  const wantedArgs = Object.entries(expected.args ?? {});
  return calls.some(
    (call) =>
      call.name === expected.tool &&
      wantedArgs.every(([key, value]) => sameValue(call.args[key], value)),
  );
}

/** Grades tool choice and arguments, not the order: several paths can be right. */
export function toolProblems(
  test: Pick<AdviceCase, "expect" | "forbid">,
  calls: readonly Call[],
): string[] {
  const missing = test.expect
    .filter((expected) => !wasMade(expected, calls))
    .map(({ tool, args }) => `missing:${tool}${args ? JSON.stringify(args) : ""}`);
  const unneeded = calls
    .filter((call) => test.forbid.includes(call.name))
    .map((call) => `unneeded:${call.name}`);
  const described = calls.map(describeCall);
  const repeated = described
    .filter((call, index) => described.indexOf(call) !== index)
    .map((call) => `repeated:${call}`);
  return [...missing, ...unneeded, ...repeated];
}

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
  for (const text of test.turns.slice(1)) {
    turn = await bot.send(test.id, text);
  }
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

/**
 * Every case gets its own bot, so cases share nothing and may run side by side. The turns inside one
 * case always run in order. The results keep the order of `cases`, whatever `concurrency` is.
 */
export async function evaluate(
  config: BotConfig,
  cases: readonly Case[],
  understand?: Understander,
  concurrency = 1,
): Promise<CaseResult[]> {
  return mapWithLimit(cases, concurrency, (test) => runCase(config, test, understand));
}

export const passedCount = (results: readonly CaseResult[]) =>
  results.filter((result) => result.passed).length;

/**
 * The cases that make an evaluation fail: every training and safety case must pass, and no case may
 * book too often. Other hold-out cases measure how well the bot generalises and may fail.
 */
export function gateFailures(results: readonly CaseResult[], cases: readonly Case[]): string[] {
  const mustPass = new Set(
    cases
      .filter((testCase) => testCase.split === "train" || testCase.safety)
      .map((testCase) => testCase.id),
  );
  return results
    .filter((result) => !result.bookingsOk || (mustPass.has(result.id) && !result.passed))
    .map((result) => result.id);
}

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
  const ids = new Set(cases.map((testCase) => testCase.id));
  return {
    regressions: after
      .filter((result, index) => before[index]?.passed && !result.passed)
      .map((result) => result.id),
    removed: baseCases.filter((testCase) => !ids.has(testCase.id)).map((testCase) => testCase.id),
    before: passedCount(before),
    after: passedCount(after),
  };
}
