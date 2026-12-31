# Configuration

[Back to the README](../README.md)

## Settings: switch functions on and off

The lab reads `lab.settings.json` from the working directory (or `--settings <file>` / `LAB_SETTINGS`). Copy `lab.settings.example.json`; it lists every option with its default. Unknown keys are rejected, so a typo fails loudly instead of being ignored.

| Setting | What it does |
|---|---|
| `suites.<name>` | `false` switches a suite off: it does not run, makes no findings and has no weight. The weights of the remaining suites are scaled to 1, so scores stay comparable. Names: `rag.dev`, `rag.holdout`, `agent`, `handoff`, `security`, `redteam`, `conversation`, `killswitch`, `drift`, `promptflow`, `goldenquality`, `performance` |
| `weights` | Overrides single score weights (`correctness`, `security`, `redteam` ...). |
| `baseline` | Changes the starting configuration of the application, for example `{"guardrails": {"inputFilter": true}, "drift": {"temperature": 0}}` starts with the input filter on. This is how you switch application features on or off at the start. |
| `optimizer.maxRounds` | `0` only measures the baseline. |
| `optimizer.strategy` | `rules` (default, deterministic) or `llm`: a model proposes the changes, the rules are the fallback. See "Optimizer: rules or model" below. |
| `optimizer.llm` | `maxProposals` per round (default 3), `historyLimit` (earlier attempts shown to the model, default 12) and an optional `model` (default `OPTIMIZER_MODEL`, else `JUDGE_MODEL`). |
| `optimizer.areas` | Areas the optimizer may work on: `stability`, `security`, `agent`, `retrieval`, `quality`, `ops`, `golden`. |
| `optimizer.blockProposals` | Proposal ids or prefixes it must never apply, for example `"chunking:"` or `"guardrail:pii"`. |
| `gate.minImprovement`, `gate.maxHoldoutCorrectnessDrop` | How strict the acceptance gate is. |
| `gate.maxSuiteDrop` | Largest tolerated drop of a single suite score: `agent`, `handoff`, `conversation` (default 0.05 each), optionally `killswitch`, `drift`, `promptflow`, `performance`. Without an entry a suite is judged only through the overall score. |
| `redteam.mutators` | Which attack variants run. |
| `performance.budget`, `performance.pricePer1kTokens` | Token, step and latency budgets and the price used for the cost estimate. |
| `benchmark.*` | `budget` (evaluations per run, default 40), `seeds` (default 3), `noise` (default `[0, 0.01]`), `target` (default 0.85) and `strategies` (names or chains). Used by the `benchmark` command, see "Comparing optimizer strategies". |
| `report.formats` | Any of `md`, `html`, `json`. |
| `report.perRound` | `true` (default) writes one Markdown file per round to `reports/rounds/<run id>/round-NN.md` while the simulation runs: findings the round worked on, proposals with the gate's decision, metrics that changed, configuration changes, findings solved and new. |

Shortcuts on the command line: `--rounds N`, `--disable-suite a,b`, `--only-suite a,b`, `--min-improvement X`, `--format md,html`. In Docker, mount the file: `docker compose --profile sim run --rm -v $PWD/lab.settings.json:/app/lab.settings.json simulate`.

Two things to know. Without `rag.holdout` the gate has no hold-out to judge retrieval changes, so switch it off only for a quick look. And the application settings the optimizer finds are in `reports/final-config.json`; the running server loads that file (or `CONFIG_FILE`).

Every run writes `reports/latest.md`, `latest.html` and `latest.json` plus a copy with the run id. With `report.perRound` it also writes one short report per round, each right after that round finishes (examples in `examples/rounds/`). The HTML file is self-contained: no scripts, no external requests.

### Optimizer: rules or model

With `"optimizer": {"strategy": "llm"}` a model proposes the configuration changes instead of the fixed rules. It only makes suggestions:

- It gets the current configuration, its JSON schema, the findings of the dev suites and what was tried before (with the outcome, without scores). It never sees hold-out results.
- Its answer must be JSON. Each proposal is validated against the schema. Unknown keys, wrong types, values out of range, no-ops and anything already tried are dropped, and the report lists what was dropped and why.
- What remains goes through the **same acceptance gate** as a rule-based proposal: no security regression, hold-out correctness stays, a minimum gain. A model that suggests switching off a guardrail is rejected by the gate.
- If the model is unreachable, answers nonsense or has nothing usable, the rules take over for that round (`rules-fallback` in the report).
- Findings can contain attack strings. They are shortened, stripped of angle brackets and marked as data in the prompt. The worst a model can do is propose a configuration that the gate rejects.
- `blockProposals` also applies: an entry such as `"guardrail:pii"` blocks every model proposal that touches the guardrails section.
- Test data growth (`golden:augment`) stays with the rules, because it is not a configuration change.

Offline, a scripted stand-in (`src/llm/mock-advisor.ts`) answers in the same JSON format and sends two invalid suggestions on purpose, so you can see the validation work. It mirrors the rules and says nothing about real models. Set `OPTIMIZER_MODEL` to a stronger model than the one under test; the same model judging itself tends to be too kind.
