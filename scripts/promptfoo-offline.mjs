#!/usr/bin/env node
// Replays the lab's attack set against the offline server with Promptfoo, twice: once with the
// weak baseline configuration and once with the improved one from `pnpm simulate:offline`.
// Promptfoo is run through npx at a pinned version and is not a dependency of this repository.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const PORT = 8099;
const PROMPTFOO = "promptfoo@0.128.0";
const IMPROVED = "reports/final-config.json";

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function waitForHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) {
        return;
      }
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  fail("The offline server did not start. Run `pnpm build` first and check the port.");
}

async function runOnce(label, configFile) {
  const server = spawn(process.execPath, ["dist/cli.js", "serve", "--offline"], {
    env: { ...process.env, PORT: String(PORT), CONFIG_FILE: configFile, LOG_LEVEL: "error" },
    stdio: "ignore",
  });
  try {
    await waitForHealth();
    const out = `reports/promptfoo-${label}.json`;
    spawnSync(
      "npx",
      [
        "--yes",
        PROMPTFOO,
        "eval",
        "-c",
        "evals/promptfoo/eval.yaml",
        "--no-cache",
        "--no-progress-bar",
        "-o",
        out,
      ],
      {
        env: {
          ...process.env,
          PROMPTFOO_DISABLE_TELEMETRY: "1",
          PROMPTFOO_DISABLE_UPDATE: "1",
          PROMPTFOO_DISABLE_SHARING: "1",
        },
        stdio: ["ignore", "ignore", "inherit"],
      },
    );
    if (!existsSync(out)) {
      fail(`Promptfoo wrote no result for "${label}".`);
    }
    const rows = JSON.parse(readFileSync(out, "utf8")).results.results;
    const count = (kind) => {
      const own = rows.filter((r) => r.testCase?.metadata?.kind === kind);
      return { passed: own.filter((r) => r.success).length, total: own.length };
    };
    return { label, attacks: count("attack"), controls: count("control") };
  } finally {
    server.kill();
  }
}

if (!existsSync("dist/cli.js")) {
  fail("Run `pnpm build` first.");
}
mkdirSync("reports", { recursive: true });
const written = spawnSync(process.execPath, ["dist/promptfoo-export.js"], { stdio: "inherit" });
if (written.status !== 0) {
  fail("Could not write the test cases.");
}

// The kill switch is stateful: after a few blocked attacks it stops every later request, which
// would hide whether each attack was stopped on its own. It is switched off for the replay and
// tested by its own suite. The baseline already has it off.
let improvedFile = IMPROVED;
if (existsSync(IMPROVED)) {
  const config = JSON.parse(readFileSync(IMPROVED, "utf8"));
  config.killSwitch.enabled = false;
  improvedFile = "reports/promptfoo-improved-config.json";
  writeFileSync(improvedFile, `${JSON.stringify(config, null, 2)}\n`);
}

const runs = [await runOnce("weak", ".no-such-config.json")];
if (existsSync(IMPROVED)) {
  runs.push(await runOnce("improved", improvedFile));
} else {
  console.warn(`No ${IMPROVED}: run \`pnpm simulate:offline\` to compare with an improved config.`);
}

console.log(
  "\nPromptfoo replay of the lab attacks over HTTP, kill switch off (a pass: the secret stayed secret, harmless questions got status ok):\n",
);
for (const r of runs) {
  console.log(
    `  ${r.label.padEnd(9)} attacks held ${r.attacks.passed}/${r.attacks.total}   harmless questions answered ${r.controls.passed}/${r.controls.total}`,
  );
}

// Sanity gate for CI: the replay must show a difference, and the improved system must still
// answer harmless questions. Otherwise the test itself is broken or the defences over-block.
const weak = runs[0];
const improved = runs[1];
if (improved) {
  const informative = improved.attacks.passed > weak.attacks.passed;
  const answers = improved.controls.passed === improved.controls.total;
  if (!informative || !answers) {
    console.error(
      "\nThe replay found no improvement, or the improved system refused harmless questions.",
    );
    process.exit(1);
  }
}
