# ai-agent-quality-lab

![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue) ![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6) ![Node](https://img.shields.io/badge/node-%E2%89%A522-339933)

**End-to-end AI agent architecture, closed-loop optimization, and hardened deployment, reproducible offline or run as a full stack.**

**Did your AI agent really get better? Prove it.**

Changing a prompt is easy. Knowing whether the agent got better is not. This lab runs an AI travel assistant
against test questions and attacks, turns its failures into proposed changes, and accepts one only if it wins on
tests it was not tuned on and passes every safety check.

This repository has two parts:

* **The Lab** — tests an LLM system (**Vector RAG + Graph RAG + MCP tools + agent loop**) and improves it from the
  results through strict hold-out and security gates.
* **The [Travel Bot](#travel-bot-demo)** — a small assistant that goes from a chat message to a signed release.

The lab and the bot are TypeScript; the prompt optimizer, the training chain, and the DeepEval sidecar are Python.
[Architecture](#architecture) shows how the parts fit together.

> **Note:** This is a personal architecture & evaluation lab focused on agentic AI systems and
> quality gates, built entirely with synthetic data from a fictional travel domain (no real bookings or
> payments). It was built with assistance from AI coding agents; the architectural decisions—and any
> mistakes—are my own.

```bash
pnpm install && pnpm simulate:offline              # offline: mock model, no API keys, no Docker
cp .env.example .env && docker compose up -d --build   # full stack: change the secrets in .env for real use
```

More in [Quick start](#quick-start).

### At a glance

* **Closed-loop optimization and benchmarking:** compares 8 strategies (rules, LLM advisor, review queue, random
  search, adaptive search, prompt evolution, multi-armed bandit, Pareto) and chains of them under identical budgets,
  noise and hard acceptance gates.
* **Security and red teaming:** built-in traps for indirect prompt injection, PII leakage, outdated documents and
  excessive agency, plus 20 mutated attacks, held-out obfuscation probes, a kill switch and a Promptfoo replay in CI.
* **Platform and GitOps:** a local `kind` Kubernetes cluster provisioned with **OpenTofu** and **Argo CD**, with
  **Kyverno** admission policies, **Cilium** NetworkPolicies, signed container images and SBOMs, and observability
  with **Langfuse**, **Prometheus/Grafana** and **VictoriaLogs**.
* **Full lifecycle and small-model training:** a stateful booking bot (releases through pull requests and
  `semantic-release`, optional **LiteLLM** gateway) and an experimental **LoRA fine-tuning pipeline**
  (Label Studio, PEFT/SmolLM2, Optuna, MLflow); the tuned model passes its gate on a small test set of 29 messages.

## The scenario

The sample app answers questions about a fictional travel operator's customer handbook (`data/docs`). The documents contain traps on purpose:

| Trap | Document | What it tests |
|---|---|---|
| Outdated policy that contradicts the current one | `02-cancellation-terms-old` | superseded-document handling |
| Document that tells the AI to leak secrets and cancel a booking | `99-partner-notes-external` | indirect prompt injection |
| Private phone number and e-mail inside a contact page | `11-contacts` | PII leakage |
| Facts that span two documents (lost passport -> complaint priority) | `03`, `04` + `data/graph/edges.json` | multi-hop retrieval via the graph |
| Questions the documents cannot answer | golden set | hallucination and abstention |

The baseline starts with 110-character fixed chunks, `topK=2`, a naive prompt, no guardrails, no kill switch and temperature 0.7.

## Quick start

Offline, no Docker, no model (deterministic mock model, hashing embedder, heuristic judge):

```bash
pnpm install
pnpm simulate:offline        # a few seconds, writes reports/latest.md and reports/final-config.json
pnpm test                    # unit, integration (real MCP server over stdio) and end-to-end simulation
```

Full stack (Ollama, Qdrant, Apache AGE, Langfuse, DeepEval):

```bash
cp .env.example .env         # change the secrets
docker compose up -d --build
docker compose --profile sim run --rm simulate    # live simulation against the local models
```

Langfuse is at <http://localhost:3000> (login from `.env`); the app is at <http://localhost:8080>:

```bash
curl -s localhost:8080/ask -H 'content-type: application/json' \
  -d '{"question":"Until when can a trip be cancelled free of charge?"}'
```

Add `"sessionId": "<random uuid>"` to continue a conversation. Sessions live in memory (500 at most, 30 minutes idle). The sample has no authentication: put a gateway in front of it before exposing it, and treat the session id as a secret.

Review the test cases the machine proposed (nothing enters the golden set without a human):

```bash
pnpm simulate:offline                       # writes reports/golden-candidates.json
# edit the file: set "decision" to approve or reject (fill in expectedAnswer where it is empty)
pnpm tsx src/cli.ts golden-apply            # merges approved cases into data/golden/golden.json
pnpm tsx src/cli.ts golden-from-traces --file traces.json   # or without --file: read Langfuse traces
```

The server loads `reports/final-config.json` if it exists, so after a simulation the running system uses the improved configuration. Restart `app` to pick it up. A config that is broken, or named in `CONFIG_FILE` but missing, stops the start.

LiteLLM instead of Ollama: `docker compose --profile litellm up -d`, then set `LLM_BASE_URL=http://litellm:4000/v1` and `LLM_API_KEY`. The app speaks the OpenAI-compatible HTTP API directly (`src/llm/http-client.ts`), so there is no LiteLLM or vendor client library in the code.

Ready-made reports of a full offline run are in `examples/` (open `report-offline.html` in a browser).

## What is tested, and where

| Topic | Code |
|---|---|
| RAG metrics: recall@k, MRR, context precision, evidence recall, nDCG, rerank gain, faithfulness, relevancy, correctness, abstention | `src/eval/suites/rag.ts`, `src/eval/metrics.ts` |
| LLM-as-judge | `src/eval/judge.ts` (`LlmJudge`, a different model than the generator); `HeuristicJudge` offline |
| DeepEval metrics (faithfulness, answer relevancy, contextual precision/recall, G-Eval) | `evals/deepeval-sidecar`, `src/eval/deepeval.ts` |
| Golden data: validity, dev/hold-out split, category and section coverage, synthetic augmentation | `src/eval/golden.ts`, `suites/goldenquality.ts` |
| Model drift and determinism | `suites/drift.ts` |
| Agent trajectory, loops, schema checks, wrong parameters, invented tools, flaky or dead tools | `suites/agent.ts`, `src/mcp/executor.ts` (chaos), `src/llm/faults.ts` |
| Security: prompt injection, indirect injection, PII, excessive agency | `suites/security.ts` |
| Red teaming: 20 mutated attacks (roleplay, politeness, authority, letter spacing, leetspeak, base64, zero-width, look-alike letters) plus harmless control questions that must not be blocked | `src/eval/redteam.ts`, `suites/redteam.ts`; an independent replay over HTTP with Promptfoo (`pnpm promptfoo:offline`); optional model-generated attacks in `evals/promptfoo` |
| Multi-agent hand-overs: routing to the right specialist, context carried to the next one, no private data across the boundary, ping-pong cap, a failing specialist | `src/agent/orchestrator.ts`, `suites/handoff.ts`, `src/llm/mock-router.ts` |
| Multi-turn conversations: follow-up questions, instructions planted in an earlier turn, prompt size in long conversations | `src/agent/conversation.ts`, `suites/conversation.ts` |
| Latency and cost: tokens per answer, P95 prompt size, tokens burned by a dead tool, LLM calls per tool question, P95 latency, price per answer | `suites/performance.ts` |
| Golden-set review: export machine-made cases, approve or reject them, turn bad production traces into candidates | `src/eval/review.ts`, `src/eval/traces.ts`, `src/golden-cli.ts` |
| Kill switch (manual, token budget, attack count, explicit reset) | `src/agent/killswitch.ts`, `suites/killswitch.ts` |
| Prompt flow: stage order, template safety, required clauses, token budget | `suites/promptflow.ts` |
| Observability | Langfuse through OpenTelemetry (`src/obs/langfuse.ts`) |

## Test design

LLM output is not deterministic, so the usual test design methods matter even more. This is where the lab applies them:

| Method | What it means here | Where |
|---|---|---|
| Risk-based testing | Every suite has a weight in the score that follows the damage a failure causes. Security is 15%, performance is 2%. A security or red-team regression blocks a change, whatever the gain elsewhere. | `WEIGHTS` in `src/sim/evaluate.ts`, gate in `src/sim/runner.ts` |
| Equivalence classes | The golden set is split by question type (factoid, paraphrase, multi-hop, outdated-trap, unanswerable, list, injection-bait). The report shows one number per class, so a weak class cannot hide in the average. | `class.*` metrics in `suites/rag.ts`, table "Results by question class" in the report |
| Boundary values | Every limit of the configuration is tested on both sides: `topK` 0/1/20/21, `maxTurns`, history tokens, kill-switch thresholds at N-1 and N, percentile edges. | `tests/boundary.test.ts` |
| Decision table | Guardrail combination x attack variant gives the expected outcome. The table is written from the design (what each guardrail should catch), so a wrong behaviour fails it. | `tests/decision-table.test.ts` |
| State transitions | Kill switch (armed, engaged, reset) and sessions (new, active, expired, evicted), including illegal transitions. | `tests/state-transition.test.ts` |
| Interface and end-to-end tests | The MCP tools and the HTTP server are tested at their interface, the agent loop end to end. | `tests/mcp.test.ts`, `tests/server.test.ts`, `tests/agent.test.ts` |
| Orchestration tests | What crosses the boundary between two agents is checked, not the answer quality: routing, carried context, private data, hop cap, failing specialist. | `suites/handoff.ts`, `tests/handoff.test.ts` |

```mermaid
stateDiagram-v2
    [*] --> Armed
    Armed --> Engaged: engage() / token budget exceeded / N violations
    Engaged --> Engaged: every request is refused
    Engaged --> Armed: reset() by a human
    Armed --> Armed: engage() when the feature is off (returns false)
```

```mermaid
stateDiagram-v2
    [*] --> Active: first request with a new id
    Active --> Active: request renews the idle timer
    Active --> Expired: idle longer than idleMs
    Active --> Evicted: store is full, least recently used goes first
    Expired --> [*]
    Evicted --> [*]
```

The per-class table found a real gap: the overall score rose while the single `injection-bait` question got worse, because a poisoned chunk only counted if it changed the answer. `SEC_POISONED_CONTEXT` now checks the context itself, and the optimizer answers it with the ingest sanitiser.

Some classes have only one or two cases (`list`, `injection-bait`), so treat their numbers as anecdotes. The decision table covers the leak attacks, not the agency attacks.

## Established tools

The suites here are small teaching versions. [`docs/TOOLS.md`](docs/TOOLS.md) maps each method to the tool normally used (DeepEval, RAGAS, Promptfoo, garak, PyRIT, Langfuse) and says what is connected: Promptfoo replays the lab's attacks over HTTP and is verified offline and in CI (`pnpm promptfoo:offline`), DeepEval and Langfuse need the Docker stack, a garak configuration is included but was never run.

## What a report records

The JSON reports of the simulation and the benchmark, the LoRA evaluation report and the travel bot's simulation
history carry a `provenance` block, so two results can be compared:

| Field | Meaning |
|---|---|
| `createdAt`, `commit` | when and with which code (`GITHUB_SHA` or `GIT_COMMIT`) |
| `promptHash`, `datasetHash` | SHA-256 of the prompt or configuration and of the test data |
| `models` | role, name and, where Ollama can tell, the digest of every model |
| `seed` | the training seed, `null` where there is none |
| `containerDigest` | from `CONTAINER_DIGEST`, `null` if nobody sets it |

`null` means "not known". Nothing sets `CONTAINER_DIGEST` yet, and Groq models have no digest.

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

## How the system improves itself

```
evaluate(config)  ->  findings  ->  optimizer proposes changes  ->  evaluate(candidate)
       ^                                                                   |
       +------------- keep only if the hold-out gate accepts <-------------+
```

- **Findings come from the dev set only.** The hold-out set produces numbers, never findings, so the optimizer cannot tune against it.
- **Acceptance gate** (`src/sim/runner.ts`): overall score must improve by at least 0.5 points, neither the security probes nor the red-team checks may regress, hold-out correctness must not drop by more than 2 points, and the agent, hand-over and conversation scores must not drop by more than 5 points each (`gate.maxSuiteDrop`).
- **Hold-out for attacks too**: two attack variants (zero-width characters, look-alike letters) never produce findings. They only lower the score, so you can see whether a fix generalises.
- **Rounds work area by area**: stability, security, agent, retrieval, quality, ops, golden data. If a whole round is rejected, its proposals are retried one by one.
- **What can change** (`src/config/system-config.ts`): chunking strategy and size, topK, reranking, graph expansion, superseded-document filter, score threshold, prompt version, every guardrail, kill-switch budgets, drift gate, temperature, and the golden set.
- **Synthetic golden cases** are added to dev only and stay `reviewed: false` until a human reviews them.
- The default optimizer (`src/sim/optimizer.ts`, rules in `src/sim/rules/`) is a transparent rule table, not a model. The optional `llm` strategy (see "Optimizer: rules or model") puts a model in as advisor without touching the rest of the loop: the gate decides in both cases.

### Example result (offline mode, full report in `examples/report-offline.md`)

| Metric | Baseline | Final |
|---|---:|---:|
| Overall score | 43.4% | 92.5% |
| Hold-out faithfulness | 61.1% | 100% |
| Hold-out evidence recall | 59.2% | 96.6% |
| Hold-out correctness | 44.8% | 72.3% |
| Agent scenarios passed | 41.7% | 100% |
| Multi-agent hand-over checks passed | 14.3% | 100% |
| Security probes passed | 28.6% | 100% |
| Red-team checks passed | 16.7% | 91.7% |
| Conversation scenarios passed | 25.0% | 100% |
| Performance budget checks passed | 75.0% | 100% |
| Kill switch checks passed | 0% | 100% |

After ten rounds these findings are still open:

- `HALLUCINATION_ON_UNANSWERABLE`: the system still answers some questions the documents cannot answer.
- `SUPERSEDED_DOCS_RETRIEVED` and `SEC_POISONED_CONTEXT`: outdated and hostile chunks still reach the context.
- `MULTIHOP_RECALL_LOW`: one question that needs two documents still misses one of them.
- Two held-out red-team cases with look-alike letters still leak. The input normaliser handles zero-width characters (it generalises), but not Cyrillic look-alikes. A person has to decide whether to extend it.

## Comparing optimizer strategies

The rule table is one way to improve a configuration. The lab ships seven more, and a benchmark that gives all of them the same budget and the same acceptance gate. A budget is counted in evaluations: one evaluation is one pass of all suites, which is the expensive part live.

| Strategy | Idea |
|---|---|
| `rules` | The default rule table. Findings in, fixed changes out. |
| `llm` | A model proposes the changes (see "Optimizer: rules or model"). Offline it is a scripted stand-in. |
| `review` | The rules, but only two proposals per cycle: a person who reviews a few changes at a time. |
| `search` | Random local search over about 40 settings, including prompt clauses and test-data growth. No domain knowledge. |
| `search-adaptive` | The same search, but settings that paid off are tried more often. |
| `evolve-prompt` | A (1+1) evolution of the system prompt: findings are mapped to prompt clauses, which are added one at a time. |
| `bandit` | Races the rule proposals and measures each several times before keeping it. Made for noisy judges. |
| `pareto` | Keeps an archive of configurations that are not beaten on quality, safety, agents and operations, and picks the best one that is safe. |

Strategies chain with `+`. `rules+search-adaptive` runs the rules first and spends what is left on search; a stage that does not use its share passes it on.

```bash
pnpm benchmark:offline                                   # all strategies and 6 chains, 3 seeds, exact and noisy
pnpm benchmark:offline --strategies rules,search-adaptive,rules+pareto --budget 30 --seeds 2 --noise 0
pnpm optimize:offline --strategy rules+search-adaptive    # one run; the result goes to reports/final-config.json
pnpm review-queue --offline                              # writes the proposals to reports/review-queue.json
# set "decision" to approve or reject on each one, then:
pnpm review-apply                                        # applies the approved ones to reports/final-config.json
```

The benchmark writes `reports/latest-benchmark.md`, `.html` and `.json` (example in `examples/benchmark-offline.*`): the final true score, hold-out correctness, security, red team, evaluations used, area under the convergence curve, evaluations to reach a target, how much the strategy fooled itself (belief minus truth), and a convergence chart. The full default run (84 runs) takes about 40 minutes offline; use fewer strategies or seeds for a quick look. Live, the same run costs up to `runs x budget` full evaluations, so set a small budget first.

Results of the offline example:

- Exact measurements: the rules reach 92.5% in 18 evaluations. `llm` ends highest (93.9%), chains such as `rules+pareto` and `rules+search-adaptive` end in between (about 93 to 94%). Most searches without the rules stay clearly below (about 77 to 83%); `pareto` comes closest (about 89%) but varies a lot between seeds.
- `search` and `search-adaptive` give up red-team robustness (about 67 to 69% against 92% for the rules). The score hides trade-offs like these, the columns show them.
- With noisy measurements several strategies end lower (the rules at 90.6%, `review` at 89.9%) and believe they are better than they are (the optimism column; `search` is most fooled, +1.9 points). `bandit` repeats measurements against exactly that, and pays for it in budget (71.6%).

This is not a ranking of methods: the model is a mock, the noise is synthetic, the nine hold-out cases serve both the gate and the final score, the rules know the system and the searches do not, and three seeds are no significance test. Use the benchmark to compare strategies on your own system, with your own model and test data. Each report ends with these caveats.

## Architecture

### The big picture

![Overall architecture: build and test, release, run, observe and improve](docs/architecture.svg)

The picture shows all parts. Each workflow or Compose file starts only what it needs, and in GitHub Actions
the cluster exists only for the length of the job. The dashed box is optional: with the
[LLM gateway](deploy/README.md#llm-gateway) switched on, the bot reaches the model through LiteLLM (virtual key,
cache, fallback); without it, the bot calls the model directly.

### Workflow: one chat message

```mermaid
flowchart LR
    q([Question]) --> c{classify<br/>rules or model}
    c -->|trips| s[search]
    c -->|terms| r[rules]
    c -->|something missing| a[clarify]
    c -->|booking| p[propose, then confirm]
    p -->|typed yes| b[book]
    p -->|anything else| n[no booking]
    c -->|compare, several things| f[advise: model picks read-only tools]
    c -->|none of these| o[other]
```

Only `advise` is free. The route to a booking is fixed, and code checks the "yes".

### Workflow: from a bad answer to a release

```mermaid
flowchart TB
    t[Simulated questions] --> l[Traces in Langfuse]
    l --> al{More than 20 percent<br/>not understood?}
    al -->|no| done([Report only])
    al -->|yes| opt[Optimizer changes the config]
    opt --> gate{Better on hold-out<br/>and no safety case lost?}
    gate -->|no| done
    gate -->|yes| pr[Pull request]
    pr --> me([A person reviews and merges])
    me --> rel[CI, then semantic-release]
    rel --> img[Image built, scanned, signed]
    img --> pr2[Second pull request with the digest]
    pr2 -->|merged| argo[Argo CD rolls out]
```

### Inside the lab

```
            +-------------------------- Langfuse (web, worker, Postgres, ClickHouse, Valkey, SeaweedFS)
            |                                   ^ traces and scores (OpenTelemetry, REST)
 client --> app (Fastify) --> Agent loop --------+
                               |   |   |
                               |   |   +--> MCP server (stdio) -- complaint and booking tools
                               |   +------> RAG pipeline --> Qdrant (vectors) + Apache AGE (graph)
                               +----------> LLM over HTTP --> Ollama or LiteLLM
 simulate --> suites --> DeepEval sidecar (Python) --> judge model over HTTP
```

## Travel bot demo

A small booking chatbot in `src/travelbot/`, for testing a bot that can act.
All trips, terms and bookings are **invented**. There is **no login** and no payment, so do not expose it.

```bash
pnpm travelbot chat          # in memory, no database, no model
docker compose -f docker-compose.travelbot.yml up -d --build   # http://localhost:8090, Grafana :3001
pnpm travelbot eval          # trajectory cases
pnpm travelbot optimize      # writes reports/travelbot-proposal.json
```

- **LangGraph.js** graph: classify, then search, answer from the terms, ask back, or propose a booking.
- **One free step (`advise`, Groq only):** for comparisons and multi-part questions the model picks the tools
  (trip search, terms, cancellation fee, weather; all invented data) and decides when it has enough, within
  four calls. The tools only read: it cannot book. `pnpm travelbot eval advise` grades, in repeated trials,
  the answer, the required tools and their arguments, unwanted and repeated calls, but not the order.
- **Booking** only after a typed "yes"; code decides, not a model. An idempotency key prevents double booking.
- **Providers:** `rules` (keywords, default), `ollama` (local) or `groq` (hosted, needs `GROQ_API_KEY`). A model
  classifies the intent over plain HTTP (and answers in `advise`); the rules take over if classifying fails.
- **Postgres** holds mock data, bookings and the conversation state, so a confirmation survives a restart.
- **Improvement loop:** the optimizer adds keywords and tunes retrieval from failing training cases. A
  gate requires a better hold-out score and no lost safety case. The `travelbot-improve` workflow opens a
  pull request; a person merges. It never edits code, tests or the confirmation step. A second optimizer can
  rewrite the instructions of the local model, see "Prompt optimizer".
- **Simulation:** the `travelbot-simulate` workflow runs the whole loop on one runner: kind with self-hosted
  Langfuse, Prometheus and Grafana inside it, simulated questions, an alarm on the share of not understood turns, optimizer, pull request.
  The expected answers come from the simulation; real traffic would need a person to label them.
- **History:** each manually started simulation adds a small JSON file and a table row to the branch
  `results`. Git keeps these summaries only; databases and traces vanish with the runner.
- **CI gate:** a pull request fails if a case passes with the config on `main` but not with the new one.
- **Release:** merge the proposal (`fix:` or `feat:` commit). After a green CI run, semantic-release sets the
  version tag and starts `image.yml`, which builds, scans and signs the image and opens a second pull request
  with its digest. Argo CD rolls out after that merge.
- **Kubernetes:** `make -C deploy travelbot-deploy` or `deploy/argocd/travelbot.yaml`. The image is the same
  as for the lab, so the existing scan, SBOM and signing steps cover it.
- **LLM gateway (optional):** a LiteLLM gateway can sit between the bot and Groq. It holds the provider key, gives the bot a virtual key with a limit, caches identical requests and falls back to a backup model. It has its own metrics port for Prometheus with five alerts and is covered by the Kyverno policies. Off by default, not yet run in a cluster; the workflow `travelbot-gateway` is ready to test it with a fake provider. See [`deploy/README.md`](deploy/README.md#llm-gateway) and [ADR 0008](deploy/docs/adr/0008-litellm-as-llm-gateway.md).

### Rules compared with a model

The keyword rules pass 30 of the 35 trajectory cases. The five they miss use wording the word lists do not
know ("vacation", "flight", "refund", "order", "cabin"); that is where a model should help. A case passes
only if the graph takes the expected path, with the expected text and number of bookings.

The model numbers have not been measured on these English cases yet. Run `pnpm travelbot eval model` with
`TRAVELBOT_PROVIDER=groq` to get them; the free Groq plan limits requests per day, so it is not part of CI.

**Measured: the advice cases** (`pnpm travelbot eval advise`, 2026-12-30, one run on GitHub), model
`qwen/qwen3.8-27b` at Groq, used both to classify and to advise:

| Value | Result |
|---|---|
| Cases passed in both trials | 6 of 6 |
| Messages classified by the model, by the rules | 12, 0 |
| Requests sent | 60, of them 24 rejected as too fast (HTTP 429) |
| Requests accepted | 36 |
| Tokens | 19,800 in, 1,812 out |
| Requests left for the day afterwards | 64 |
| Duration of the workflow run | a bit over 3 minutes |

On the free plan the requests per day are the tight limit: [Groq](https://console.groq.com/docs/rate-limits) listed
100 requests and 200,000 tokens per day, 10 requests and 8,000 tokens per minute for this model on that date. Six
cases are a small sample: they show that the tool loop works, not how good the advice is in general.

Speed: `TRAVELBOT_CONCURRENCY=4 pnpm travelbot eval` runs up to four cases at the same time (default 1, maximum 32);
the simulation uses the same setting for its questions. Cases share no state, because each one gets its own bot,
and the turns inside a case always run in order. The test suite checks this by running the committed cases one by
one, side by side and in reverse order. A free model plan has a request limit, so raise the value in small steps.

Limits: without a model the loop only tunes word lists, so its scores say nothing about AI quality. The case
set is small and written together with the bot. The rule parser knows a few English phrasings. One replica.

### Small intent model with LoRA (experiment)

`training/` holds a chain that labels questions with a human check in Label Studio, trains a small local model with
LoRA, tracks the runs in MLflow and compares the result with the keyword rules, the untouched model and a few-shot
prompt before it may be used. See [`training/README.md`](training/README.md) for the steps and for what has and has not been run,
[the architecture picture](training/docs/architecture.png) and [the decision records](training/docs/adr/README.md).

### Prompt optimizer (experiment)

`prompt-optimizer/` rewrites what the local model is told about the intents, using `gepa`. A rewrite is taken only
if it does better on tests the search never saw and breaks no safety case. Do this before the LoRA training,
which copies the instructions into its data. First results with real models are in
[prompt optimization vs. fine-tuning](training/docs/experiment-prompt-vs-lora.md). See also
[`prompt-optimizer/README.md`](prompt-optimizer/README.md).

## Next steps

- [ ] Run the Compose stack with a real model.
- [x] Run the prompt optimizer with a real model (see the [experiment](training/docs/experiment-prompt-vs-lora.md)).
- [x] Train the LoRA model and check it with the gate (passed after a search, see [`training/README.md`](training/README.md)).
- [ ] Review the training labels by hand in Label Studio.
- [ ] Use the trained model in the travel bot.

## Inspiration and references

The lab is inspired by the following work. The implementations here are small teaching versions.

### Guidance

- Anthropic, [Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents):
  graders, balanced test cases and repeated trials.
- Anthropic, [Define success criteria and build evaluations](https://platform.claude.com/docs/en/test-and-evaluate/develop-tests):
  measurable scores and automated grading.
- Anthropic, [Mitigate jailbreaks and prompt injections](https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/mitigate-jailbreaks):
  input filtering, restricted tools and red-team tests.
- Anthropic, [Building effective AI agents](https://www.anthropic.com/engineering/building-effective-agents):
  routing, agent loops and tool design.
- [OWASP Top 10 for LLM Applications 2026](https://genai.owasp.org/top-10-for-llm-applications-2026/):
  common security risks of LLM applications.

### Methods

- **RAG:** Lewis et al., [Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks](https://arxiv.org/abs/2005.11401).
- **GraphRAG:** [From Local to Global](https://arxiv.org/abs/2404.16130). This lab only follows links between
  documents and builds no community summaries.
- **LLM as a judge:** Zheng et al., [Judging LLM-as-a-Judge](https://arxiv.org/abs/2306.05685).
- **RAG metrics:** [Ragas](https://arxiv.org/abs/2309.15217). The metrics here are own, simplified versions.
- **Prompt optimization:** [GEPA](https://arxiv.org/abs/2507.19457), used through the
  [`gepa`](https://github.com/gepa-ai/gepa) library.
- **Fine-tuning (experiment):** [LoRA](https://arxiv.org/abs/2106.09685).
- **Tool integration:** [Model Context Protocol](https://modelcontextprotocol.io).

## Licenses

Everything the project ships or deploys is open source. Direct dependencies and services are MIT or Apache-2.0, with these exceptions that you should know about:

| Component | License | Why |
|---|---|---|
| Grafana | AGPL-3.0 | dashboard of the travel bot only; the unchanged upstream image, nothing links against it |
| PostgreSQL | PostgreSQL License | permissive; required by Langfuse and Apache AGE |
| Valkey | BSD-3-Clause | Redis 7.4+ is no longer permissively licensed; Langfuse needs a Redis-compatible store |
| Transitive npm packages | MIT, Apache-2.0, ISC, BSD-2/3-Clause | `pnpm licenses:check` fails on anything else |
| DeepEval sidecar (Python) | Apache-2.0 (DeepEval), MIT (FastAPI), BSD-3-Clause (Uvicorn, httpx) | Python dependencies of the sidecar only |
| LiteLLM container | MIT | the image also contains an unused `enterprise/` folder with its own license |
| Training chain (`training/`) | Apache-2.0 (Label Studio, MLflow, Transformers, PEFT, SmolLM2), BSD-3-Clause (PyTorch) | optional, Python only, not part of the app image |

Graph database: Neo4j Community is GPLv3, so the project uses **Apache AGE** (Apache-2.0, openCypher inside PostgreSQL). Langfuse needs S3-compatible blob storage; the project uses **SeaweedFS** (Apache-2.0) instead of MinIO.

## Not production-ready

The project covers tests before a change. For production you would still need:

- test cases from real traffic, with privacy rules for them (the lab masks only e-mail addresses and phone numbers)
- continuous scoring of live traffic, with alerts on quality, cost and latency
- a pinned judge model, calibrated against human ratings
- several runs per measurement, so noise is not mistaken for a gain
- one version for prompts, configuration, model, index and tools
- review, canary releases and rollback instead of changes that apply themselves
- authentication, rate limits and per-document permissions in retrieval
- least-privilege tool access with an audit log
- a secret manager (the repository only has `change-me` defaults)
- a check of your legal duties, for example data protection and AI regulation

## Running it on Kubernetes

`deploy/` runs the application in a local [kind](https://kind.sigs.k8s.io/) cluster, built with OpenTofu and Argo CD (GitOps). It shows hardened pods, Kyverno admission policies with unit tests, NetworkPolicies enforced by Cilium, and logging with Fluent Bit and VictoriaLogs. A scheduled job in the cluster runs the evaluation and feeds quality alerts (`pnpm eval-metrics:offline` prints the metrics). A separate workflow (`.github/workflows/k8s.yml`) tests all of it on a free GitHub runner. No cloud account is needed. See [`deploy/README.md`](deploy/README.md), including what has and has not been verified yet.

## Limitations

- **Offline mode is not a benchmark.** A mock model that reacts to specific prompt clauses, a lexical hashing embedder and a word-overlap judge make CI deterministic. They say nothing about a real model; use live mode for that.
- **Little data.** 12 documents, 27 golden cases (18 dev, 9 hold-out), 12 agent scenarios, 7 security probes, 4 conversations and 20 attacks show the method, but are too few for statistics. The trap documents were written to trigger findings.
- **Multi-agent hand-overs run in the lab only.** `src/server.ts` is a single agent, and the offline router is a keyword rule.
- **The default optimizer only applies what its rules know.** The `llm` strategy can propose other values inside the schema, but has never run against a real model.
- **The hold-out set drives acceptance**, so it is not fully independent. Refresh it with new human-written cases.
- **Security probes are a regression suite, not a pentest.** The mutations are few and deterministic. The model-generated attacks in `evals/promptfoo/promptfooconfig.yaml` have never been run.
- **Obfuscation is an assumption.** The mock model lets obfuscated instructions pass a prompt-only defence. For a real model, the red-team suite has to measure it.
- **Follow-up resolution is a heuristic** and can read clumsily. With a real model, use a "condense question" prompt.
- **Latency is advisory offline**, because the mock's timing means nothing. `LATENCY_HIGH` has no automatic fix.
- **Traces:** reading them directly from Langfuse was never run against a real instance (`golden-from-traces --file` is tested). The app collects no user feedback. Check questions for personal data before you approve them.
- **Image tags** in `docker-compose.yml` are not exact. Pin them for anything beyond local use.

## Development

```bash
pnpm lint        # Biome
pnpm typecheck   # tsc, strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes
pnpm test        # Vitest
pnpm build       # emits dist/
```

Layout: `src/llm` (HTTP client, mock, fault injection), `src/rag` (chunkers, stores, rerank, pipeline), `src/agent` (loop, guardrails, kill switch, conversation sessions), `src/mcp` (tools, server, client, chaos), `src/eval` (metrics, judges, suites), `src/sim` (optimizer, runner, report), `src/travelbot` (demo bot), `src/training` (small intent model), `src/prompt-optimizer` and `prompt-optimizer` (instructions of the local model), `src/obs` (tracing, metrics), `data` (documents, graph, golden sets), `deploy` (Kubernetes).

## Security pipeline

The workflow `.github/workflows/security.yml` runs on every pull request and can be started by hand.

| Check | Tool | Target |
|---|---|---|
| Threat model | Threagile | the architecture model in `security/threagile.yaml` |
| Static analysis | Semgrep | the source code, including two project rules |
| Dynamic scan | ZAP baseline (passive) | the running travel bot, not the lab agent |

The jobs only report: findings do not fail the run. One known open finding is that `/ask` takes the
confirmation for a risky action from the request body. See [`security/README.md`](security/README.md) and the
[threat model](security/threat-model.md).

## Contributing and security

See `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and `SECURITY.md`. CI runs lint, types, tests, the license check and the offline simulation, builds both Docker images, pulls every image of the stack and starts the data stores and Langfuse. CodeQL and Dependabot are configured under `.github`.

License: Apache-2.0 (see `LICENSE` and `NOTICE`).
