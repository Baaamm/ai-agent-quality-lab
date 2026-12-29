import { Bot } from "./bot.js";
import type { BotConfig } from "./config.js";
import { type AdviceCase, describeCall, toolProblems } from "./evaluate.js";

/** Asks one question with a fresh bot, prints the outcome and says whether it passed. */
async function runTrial(config: BotConfig, test: AdviceCase, trial: number): Promise<boolean> {
  const bot = new Bot(config);
  const turn = await bot.send(`${test.id}-${trial}`, test.question);
  const bookings = await bot.store.bookingCount();
  const missing = test.mentions.filter((word) => !turn.reply.includes(word));
  const problems = toolProblems(test, turn.calls ?? []);
  const passed =
    turn.path.includes("advise") && !missing.length && !problems.length && bookings === 0;

  const used = (turn.calls ?? []).map(describeCall).join(" ");
  const missingNote = missing.length ? ` missing=${missing.join(",")}` : "";
  const toolNote = problems.length ? ` ${problems.join(" ")}` : "";
  console.log(
    `${passed ? "ok  " : "FAIL"} ${test.id} #${trial} ${turn.path.join(">")} tools=${used}${missingNote}${toolNote}`,
  );
  console.log(`     ${turn.reply.replace(/\s+/g, " ")}`);
  return passed;
}

async function passesEveryTrial(
  config: BotConfig,
  test: AdviceCase,
  trials: number,
): Promise<boolean> {
  let passed = 0;
  for (let trial = 1; trial <= trials; trial++) {
    if (await runTrial(config, test, trial)) {
      passed += 1;
    }
  }
  return passed === trials;
}

/**
 * Questions with a free answer, so the outcome is graded, not the exact path: every expected word
 * is in the reply and nothing was booked. A case runs several times and counts only if every trial
 * passes. Returns how many cases did.
 */
export async function evaluateAdvice(
  config: BotConfig,
  cases: readonly AdviceCase[],
  trials: number,
): Promise<number> {
  let stable = 0;
  for (const test of cases) {
    if (await passesEveryTrial(config, test, trials)) {
      stable += 1;
    }
  }
  return stable;
}
