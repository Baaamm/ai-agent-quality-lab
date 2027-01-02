# The lab

[Back to the README](../README.md)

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

## What is tested, and where

| Topic | Code |
|---|---|
| RAG metrics: recall@k, MRR, context precision, evidence recall, nDCG, rerank gain, faithfulness, relevancy, correctness, abstention | `src/eval/suites/rag.ts`, `src/eval/metrics.ts` |
| LLM-as-judge | `src/eval/judge.ts` (`LlmJudge`, a different model than the generator), [first live run](judge-live.md) with one request per answer (`src/judge-run`); `HeuristicJudge` offline |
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

## Established tools

The suites here are small teaching versions. [`docs/TOOLS.md`](TOOLS.md) maps each method to the tool normally used (DeepEval, RAGAS, Promptfoo, garak, PyRIT, Langfuse) and says what is connected: Promptfoo replays the lab's attacks over HTTP and is verified offline and in CI (`pnpm promptfoo:offline`), DeepEval and Langfuse need the Docker stack, a garak configuration is included but was never run.

## How the system improves itself

One round, step by step:

| Step | What happens | Why |
|---|---|---|
| 1. Measure | Test suites run questions, conversations and attacks against the assistant. | A number instead of a gut feeling. |
| 2. Find | Each problem becomes a finding, for example "answers vary between identical runs". | It says what to fix. |
| 3. Change | The optimizer proposes a change to the configuration: chunking, retrieval, prompt, guardrails or temperature. It never changes code. | Small changes can be checked and undone. |
| 4. Check | The tests run again, including a hold-out set that never produces findings. | So the optimizer cannot just learn the test. |
| 5. Decide | A gate keeps the change only if the score rises, no security or red-team check gets worse and the hold-out results hold up. | A better average must not hide a new hole. |

**Example, round 1 of the offline run:** identical questions got different answers. The proposal was to lower the
temperature from 0.7 to 0. The overall score rose from 43.4% to 44.6%, so the change was kept. After ten rounds the
score is 92.5%. Some findings are still open and are left for a person ([all rounds](../examples/rounds/)).

The loop in detail:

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

## Running it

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

A risky action, such as cancelling a booking, is not run by `/ask` when `requireConfirmationForRisky` is on
(it is off in the baseline). The answer then has `"status": "confirmation_required"` and a `confirmationId`, which
works once and for five minutes:

```bash
curl -s localhost:8080/confirm -H 'content-type: application/json' -d '{"confirmationId":"<id>"}'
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

## Running it on Kubernetes

`deploy/` runs the application in a local [kind](https://kind.sigs.k8s.io/) cluster, built with OpenTofu and Argo CD (GitOps). It shows hardened pods, Kyverno admission policies with unit tests, NetworkPolicies enforced by Cilium, and logging with Fluent Bit and VictoriaLogs. A scheduled job in the cluster runs the evaluation and feeds quality alerts (`pnpm eval-metrics:offline` prints the metrics). A separate workflow (`.github/workflows/k8s.yml`) tests all of it on a free GitHub runner. No cloud account is needed. See [`deploy/README.md`](../deploy/README.md), including what has and has not been verified yet.

## Inside the lab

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
