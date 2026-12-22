# Examples

Reports from a full simulation in offline mode. They are generated, not written by hand. The numbers come from the mock model, so they show how the improvement loop reacts, not how a real model performs.

| File | What it shows | Command |
|---|---|---|
| `report-offline.md`, `.html`, `.json` | Default run with the rule-based optimizer: before and after, results by question class, every round, remaining findings | `pnpm simulate:offline` |
| `report-offline-llm.md` | The same run with `optimizer.strategy: "llm"` and the scripted stand-in model (it sends two invalid suggestions on purpose) | `pnpm simulate:offline --settings lab.settings.json`, with `{"optimizer": {"strategy": "llm"}}` in the file |
| `benchmark-offline.md`, `.html`, `.json` | All strategies and chains under the same budget (40 evaluations, 3 seeds, exact and noisy measurements) with convergence charts | `pnpm benchmark:offline` (about 40 minutes) |
| `rounds/round-01.md` to `round-10.md` | One report per round of the default run: what the round worked on, what the gate decided, what changed | written automatically, see `report.perRound` |

Open the `.html` file in a browser. Reports of your own runs go to `reports/` (ignored by git).
