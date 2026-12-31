# Test design

[Back to the README](../README.md)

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
