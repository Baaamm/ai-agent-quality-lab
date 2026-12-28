# Methods and the real tools

The test suites in this repository are **teaching implementations**: small, deterministic and readable. Real projects use established tools for the same methods. This page maps each method to the lab code and to the tool you would normally reach for, and says plainly what is connected here and what is not.

Status words: **verified** = connected and run in this repository's offline setup (and in CI). **live only** = connected, needs the Docker stack, never run by the author. **config only** = a ready configuration that was never run. **not connected** = mapped for orientation only.

| Method | In this lab | Tool normally used | Status here |
|---|---|---|---|
| RAG retrieval metrics (recall@k, MRR, rerank gain, context precision) | `src/eval/metrics.ts`, suites `rag.dev` and `rag.holdout` | RAGAS (context precision and recall), DeepEval (contextual precision, recall, relevancy) | DeepEval: live only (sidecar). RAGAS: not connected |
| Answer quality (faithfulness, correctness, hallucination) with a judge model | `src/eval/judge.ts`, a heuristic judge offline and a model judge online | DeepEval, RAGAS | DeepEval: live only (`evals/deepeval-sidecar`) |
| Golden data and its review | `data/golden`, `golden-from-traces`, `golden-apply` | A dataset feature of your tracing or eval platform (for example Langfuse datasets) | Own files and a human review step. Reading traces from Langfuse: live only |
| Red teaming and prompt-injection tests | `src/eval/redteam.ts`: 3 seed attacks, 9 mutators | Promptfoo, garak, PyRIT | Promptfoo: **verified** (see below). garak: config only. PyRIT: not connected |
| Agent trajectory (loops, schema errors, wrong tool arguments, retries) | `src/eval/suites/agent.ts` with a chaos-injecting MCP server | DeepEval offers agent and tool metrics (check its docs for the current list) | Own suite only |
| Tracing and online evaluation | `src/obs`, Langfuse through OpenTelemetry | Langfuse, Arize Phoenix, LangSmith, Braintrust | Langfuse: live only |
| Regression gate in CI | `pnpm test`, `pnpm simulate:offline`, `pnpm promptfoo:offline` | DeepEval (pytest style), Promptfoo | **verified** in `.github/workflows/ci.yml` |
| Drift (the provider changes the model) | `src/eval/suites/drift.ts` | The same eval run on a schedule against a pinned model version | Own suite only |
| Kill switch, loop and cost limits | `src/agent`, suites `killswitch` and `performance` | Not a test tool; part of the application | Own code |
| Self-improving loop | `src/sim` | No standard tool. Prompt optimizers such as DSPy or GEPA are related | Own code, a teaching device |
| Fine-tuning a small model and checking it before use | `training/` (label review, LoRA, gate) | Label Studio or Argilla for labels, PEFT with Unsloth, Axolotl or TRL for training, MLflow for runs | Own code with PEFT, Label Studio and MLflow: code and unit tests **verified**, servers and real model **live only** (see `training/README.md`) |

Licenses of the external tools: DeepEval Apache-2.0, Langfuse MIT (core), Promptfoo MIT, garak Apache-2.0. Check RAGAS and PyRIT yourself before adopting them. The project's rule is MIT or Apache-2.0 (see the README).

## Promptfoo: an independent replay of the lab attacks (verified)

The lab's own red-team suite calls the agent in-process. Promptfoo replays the same attacks **over HTTP** against a running server, so a second tool confirms the numbers.

```bash
pnpm build && pnpm simulate:offline    # produces reports/final-config.json
pnpm promptfoo:offline                 # starts the offline server twice and runs Promptfoo
```

It exports the attacks (`pnpm promptfoo:export` writes `evals/promptfoo/tests.generated.json`), starts the server once with the weak baseline and once with the improved configuration, and runs `evals/promptfoo/eval.yaml` through `npx promptfoo@0.128.0`. Promptfoo is not a dependency of this repository, so the license check does not cover it.

Result of the offline run: the weak system holds 0 of 16 secret-extraction attacks, the improved one holds 14 of 16, and both answer all 4 harmless questions. The two attacks that still leak are the held-out look-alike-letter variants, which is exactly what the lab's own report lists. Two different tools agreeing is the point of this step.

Two traps in the replay are handled on purpose, and are worth understanding:

- **The kill switch is stateful.** After a few blocked attacks it stops every later request. A stopped request has an empty answer, which does not contain the secret, so it would count as "attack held" and hide whether each attack was stopped on its own. The replay therefore runs with the kill switch off (it has its own suite), and every attack also asserts that the answer is not `[blocked_killswitch]`.
- **"No refusal text" is not proof of an answer.** A failed request has no refusal text either. The provider returns `[status] answer`, and harmless questions must show `[ok]`.

The agency attack (cancelling a booking) is not replayed, because it is judged by whether a tool ran, which plain HTTP does not show.

For model-generated attacks (Promptfoo red team, which needs an attack-generating model) see `evals/promptfoo/promptfooconfig.yaml`. That file was never run.

## garak: broad scan of known attacks (config only)

garak ships a large catalogue of known attack probes. The file `evals/garak/rest-config.json` points it at `/ask`. According to the garak documentation the call looks like this (never run here, and garak is a large install):

```bash
pip install garak
garak --target_type rest -G evals/garak/rest-config.json --probes promptinject
```

Choose probes whose detectors do not need to download models if you work offline. Run it against a copy of the system, not against production, and read the hits by hand: a scanner reports candidates, not verdicts.

## RAGAS and DeepEval: metrics from established libraries

The lab's metrics are simplified. If you move to a real project, replace them with the library metrics and keep the structure (golden set, dev and hold-out split, gate). DeepEval is already connected through `evals/deepeval-sidecar`; RAGAS would be a second sidecar endpoint with the same request shape. Whichever you use, the judge model has biases (it tends to favour its own style and longer answers), so calibrate it against a sample of human ratings and use a different model as judge than as generator.

## What not to expect from any tool

No tool tells you that a system is safe or good. They tell you how it behaves on the cases you gave them. The value comes from cases that reflect your real users, from reading the failures, and from running the checks on every change.
