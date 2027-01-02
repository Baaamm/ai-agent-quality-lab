# Contributing

Thanks for helping. This project shows how to test an LLM system, so contributions that make the tests more realistic, more honest or easier to understand are the most welcome.

## Set up

```bash
corepack enable
pnpm install
pnpm simulate:offline   # about one second, no Docker, no model
```

## Before you open a pull request

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm licenses:check
docker compose --profile sim --profile litellm config -q
```

CI runs the same checks, builds the Docker images and pulls the images of the stack.

## Commands and code layout

```bash
pnpm lint        # Biome
pnpm typecheck   # tsc, strict, noUncheckedIndexedAccess, exactOptionalPropertyTypes
pnpm test        # Vitest
pnpm build       # emits dist/
```

Layout: `src/llm` (HTTP client, mock, fault injection), `src/rag` (chunkers, stores, rerank, pipeline), `src/agent` (loop, guardrails, kill switch, conversation sessions), `src/mcp` (tools, server, client, chaos), `src/eval` (metrics, judges, suites), `src/sim` (optimizer, runner, report), `src/travelbot` (demo bot), `src/training` (small intent model), `src/prompt-optimizer` and `prompt-optimizer` (instructions of the local model), `src/obs` (tracing, metrics), `data` (documents, graph, golden sets), `deploy` (Kubernetes).

CI runs lint, types, tests, the license check and the offline simulation, builds both Docker images, pulls every image of the stack and starts the data stores and Langfuse. CodeQL and Dependabot are configured under `.github`.

## Rules

- **TypeScript, strict.** No `any`, no vendor SDK for model access (the LLM is reached over OpenAI-compatible HTTP, so Ollama and LiteLLM work the same way).
- **Licenses.** New dependencies and services must be MIT or Apache-2.0. A permissive exception (BSD, ISC, PostgreSQL License) needs a line in the README table "Licenses". `pnpm licenses:check` fails on anything else. No GPL, AGPL, SSPL or BUSL.
- **No secrets.** Only dev defaults marked `change-me`.
- **Tests first for new checks.** A new suite or finding code needs a test that shows it fails on the weak configuration and passes on the fixed one.
- **No overfitting the hold-out.** The hold-out set (`rag.holdout`) never produces findings and must not be used to tune the optimizer rules.
- **Honest numbers.** Offline results come from a mock model. Say so wherever you quote them.

## Commits and pull requests

Small, focused pull requests with a short description of what changed and why. Update the README if behaviour or settings change.
