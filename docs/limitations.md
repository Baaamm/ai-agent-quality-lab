# Limitations

[Back to the README](../README.md)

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
