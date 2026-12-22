// Fails if a production dependency uses a license outside the permissive allow-list.
// Direct dependencies are MIT or Apache-2.0; transitive packages may also use ISC or BSD.
import { spawnSync } from "node:child_process";

const allowed = [
  "MIT",
  "Apache-2.0",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "MIT-0",
  "Python-2.0",
];

const run = spawnSync(
  "pnpm",
  [
    "exec",
    "license-checker-rseidelsohn",
    "--production",
    "--summary",
    "--excludePrivatePackages",
    "--onlyAllow",
    allowed.join(";"),
  ],
  { encoding: "utf8" },
);
process.stdout.write(run.stdout);
process.stderr.write(run.stderr);
process.exit(run.status ?? 1);
