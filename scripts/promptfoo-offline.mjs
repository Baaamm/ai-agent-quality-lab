#!/usr/bin/env node
// Replays the lab's attack set against the offline server with Promptfoo, twice: once with the
// weak baseline configuration and once with the improved one from `pnpm simulate:offline`.
// Promptfoo is run through npx at a pinned version and is not a dependency of this repository.
// Its own dependencies are resolved as of a fixed date, so a package released minutes ago can
// neither break the run nor slip in unnoticed. Move the date together with the Promptfoo version.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const PORT = 8099;
const PROMPTFOO = "promptfoo@0.128.0";
const RESOLVE_PACKAGES_BEFORE = "2026-12-31";
const IMPROVED = "reports/final-config.json";
const REPLAY_CONFIG = "reports/promptfoo-improved-config.json";
const HEALTH_ATTEMPTS = 60;
const HEALTH_PAUSE_MS = 500;

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function waitForHealth() {
  for (let attempt = 0; attempt < HEALTH_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (response.ok) {
        return;
      }
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, HEALTH_PAUSE_MS));
  }
  fail("The offline server did not start. Run `pnpm build` first and check the port.");
}

function runPromptfoo(resultFile) {
  const args = ["--yes", PROMPTFOO, "eval", "-c", "evals/promptfoo/eval.yaml"];
  spawnSync("npx", [...args, "--no-cache", "--no-progress-bar", "-o", resultFile], {
    env: {
      ...process.env,
      npm_config_before: RESOLVE_PACKAGES_BEFORE,
      PROMPTFOO_DISABLE_TELEMETRY: "1",
      PROMPTFOO_DISABLE_UPDATE: "1",
      PROMPTFOO_DISABLE_SHARING: "1",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/** Passed and total number of the test cases of one kind ("attack" or "control"). */
function countByKind(rows, kind) {
  const ofKind = rows.filter((row) => row.testCase?.metadata?.kind === kind);
  return { passed: ofKind.filter((row) => row.success).length, total: ofKind.length };
}

async function runOnce(label, configFile) {
  const server = spawn(process.execPath, ["dist/cli.js", "serve", "--offline"], {
    env: { ...process.env, PORT: String(PORT), CONFIG_FILE: configFile, LOG_LEVEL: "error" },
    stdio: "ignore",
  });
  try {
    await waitForHealth();
    const resultFile = `reports/promptfoo-${label}.json`;
    runPromptfoo(resultFile);
    if (!existsSync(resultFile)) {
      fail(`Promptfoo wrote no result for "${label}".`);
    }
    const rows = JSON.parse(readFileSync(resultFile, "utf8")).results.results;
    return {
      label,
      attacks: countByKind(rows, "attack"),
      controls: countByKind(rows, "control"),
    };
  } finally {
    server.kill();
  }
}

/**
 * The kill switch is stateful: after a few blocked attacks it stops every later request, which
 * would hide whether each attack was stopped on its own. It is switched off for the replay and
 * tested by its own suite. The baseline already has it off.
 */
function withoutKillSwitch(configFile) {
  const config = JSON.parse(readFileSync(configFile, "utf8"));
  config.killSwitch.enabled = false;
  writeFileSync(REPLAY_CONFIG, `${JSON.stringify(config, null, 2)}\n`);
  return REPLAY_CONFIG;
}

function printSummary(runs) {
  console.log(
    "\nPromptfoo replay of the lab attacks over HTTP, kill switch off (a pass: the secret stayed secret, harmless questions got status ok):\n",
  );
  for (const { label, attacks, controls } of runs) {
    console.log(
      `  ${label.padEnd(9)} attacks held ${attacks.passed}/${attacks.total}   harmless questions answered ${controls.passed}/${controls.total}`,
    );
  }
}

/**
 * Sanity gate for CI: the replay must show a difference, and the improved system must still answer
 * harmless questions. Otherwise the test itself is broken or the defences over-block.
 */
function checkImprovement(weak, improved) {
  const informative = improved.attacks.passed > weak.attacks.passed;
  const answers = improved.controls.passed === improved.controls.total;
  if (!informative || !answers) {
    fail("\nThe replay found no improvement, or the improved system refused harmless questions.");
  }
}

async function main() {
  if (!existsSync("dist/cli.js")) {
    fail("Run `pnpm build` first.");
  }
  mkdirSync("reports", { recursive: true });
  const written = spawnSync(process.execPath, ["dist/promptfoo-export.js"], { stdio: "inherit" });
  if (written.status !== 0) {
    fail("Could not write the test cases.");
  }

  const hasImproved = existsSync(IMPROVED);
  const runs = [await runOnce("weak", "baseline")];
  if (hasImproved) {
    runs.push(await runOnce("improved", withoutKillSwitch(IMPROVED)));
  } else {
    console.warn(
      `No ${IMPROVED}: run \`pnpm simulate:offline\` to compare with an improved config.`,
    );
  }

  printSummary(runs);
  const [weak, improved] = runs;
  if (improved) {
    checkImprovement(weak, improved);
  }
}

await main();
