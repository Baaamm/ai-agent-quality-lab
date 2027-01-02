# Travel bot

[Back to the README](../README.md)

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
- **LLM gateway (optional):** a LiteLLM gateway can sit between the bot and Groq. It holds the provider key, gives the bot a virtual key with a limit, caches identical requests and falls back to a backup model. It has its own metrics port for Prometheus with five alerts and is covered by the Kyverno policies. Off by default. The workflow `travelbot-gateway` tests it in a kind cluster with a fake provider (passed on GitHub, 2027-01-01); it has not been tried with a live Groq account. See [`deploy/README.md`](../deploy/README.md#llm-gateway) and [ADR 0008](../deploy/docs/adr/0008-litellm-as-llm-gateway.md).

## Rules compared with a model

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

## Small intent model with LoRA (experiment)

`training/` holds a chain that labels questions with a human check in Label Studio, trains a small local model with
LoRA, tracks the runs in MLflow and compares the result with the keyword rules, the untouched model and a few-shot
prompt before it may be used. See [`training/README.md`](../training/README.md) for the steps and for what has and has not been run,
[the architecture picture](../training/docs/architecture.png) and [the decision records](../training/docs/adr/README.md).

## Use the trained model

The workflow `travelbot-model-release` publishes the model of a train run as a GitHub release. To run the bot with it,
locally or in GitHub Codespaces:

```bash
export LORA_MODEL_TAG=travelbot-model-<train run id>
docker compose -f docker-compose.travelbot.yml -f docker-compose.travelbot-lora.yml up -d --build
```

The download is checked against its SHA-256 sum. Without the second file the bot uses its keyword rules.

## Prompt optimizer (experiment)

`prompt-optimizer/` rewrites what the local model is told about the intents, using `gepa`. A rewrite is taken only
if it does better on tests the search never saw and breaks no safety case. Do this before the LoRA training,
which copies the instructions into its data. First results with real models are in
[prompt optimization vs. fine-tuning](../training/docs/experiment-prompt-vs-lora.md). See also
[`prompt-optimizer/README.md`](../prompt-optimizer/README.md).

## Workflow: one chat message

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

## Workflow: from a bad answer to a release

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

## Queue mode

![Travel bot in queue mode](travel-bot-queue.svg)

Without the queue, one process takes the request and runs the bot. That is enough for a few users, and it
stays the default. Queue mode shows how the same bot scales:

1. The API puts the message into a Valkey queue and waits for the answer (up to 60 seconds).
2. A worker takes it. Before it answers, it takes a lock for this session in Postgres, so two messages of one
   session never run at the same time, even on two pods.
3. The conversation state is in Postgres (LangGraph checkpoints), so the next message can go to any worker.
4. KEDA looks at the length of the queue and changes the number of workers, from 0 to 5.

How KEDA scales: it reads the two BullMQ lists in Valkey (waiting and active messages) every 5 seconds. It does
not use Prometheus. KEDA starts the first worker itself. From one worker on, a HorizontalPodAutoscaler that KEDA
creates aims at 4 messages per pod, waiting and active ones added up (`scalingModifiers` in KEDA). After 60 seconds without messages the workers go back to zero. Going down
from several pods takes longer, because the autoscaler waits 5 minutes by default.

| What | Where |
|---|---|
| Queue, API side and worker side | `src/travelbot/queue.ts` |
| Session lock across pods | `src/travelbot/session-lock.ts` |
| Kubernetes objects | `deploy/helm/travelbot/templates/queue-*.yaml` |
| Test in a kind cluster, with and without the LLM gateway | `deploy/queue/test.sh` |

Limits:

- With no worker running, the first message waits until a pod has started.
- The autoscaler looks every 15 seconds, so more workers come a moment after a burst of messages.
- The queue and Postgres are one pod each. If one of them is down, the bot is down.
- A message that waited longer than 60 seconds is dropped, so nothing is booked after the customer got an error.
  A turn that already runs is finished, even if the API has stopped waiting.
- BullMQ runs a job a second time if a worker dies in the middle of it. A booking is then still made only once,
  because it has an idempotency key.
- The message text is in the queue's memory while the job runs, and up to 10 minutes after a failed one.
  Logs never contain it.
