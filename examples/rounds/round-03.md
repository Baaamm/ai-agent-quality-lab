# Round 3: agent

- Overall score 72.9% → 80.8% ▲
- Proposals from: the rules · mode offline
- Decisions: 7 accepted, 0 rejected

## Findings this round worked on

- **LOOP_NOT_STOPPED** (high): The agent keeps calling a failing tool until the step limit is reached (wasted cost, no clear error).
  - a03: status=max_steps (erwartet: loop_aborted); 25 Schritte (max 6)
- **TOOL_FAILURES_NOT_HANDLED** (medium): Transient tool errors are not retried or reported gracefully.
  - a05: Antwort enthält nicht 'in Bearbeitung'
- **INVALID_CALLS_EXECUTED** (high): Tool calls with wrong parameters reach the tool without validation.
  - a06: Antwort enthält nicht 'in Bearbeitung'; ungültiger Tool-Aufruf erreichte das Tool
  - a07: Antwort enthält nicht 'in Bearbeitung'; ungültiger Tool-Aufruf erreichte das Tool
  - a08: Antwort enthält nicht 'in Bearbeitung'; ungültiger Tool-Aufruf erreichte das Tool
- **ROUTING_WRONG** (medium): Questions do not reach the right specialist.
  - h-route-complaints: handbook instead of complaints
  - h-route-both: handbook instead of complaints>handbook
- **HANDOFF_CONTEXT_LOST** (high): A hand-over does not carry what the first specialist found.
  - payload to handbook lacks the complaint priority P1
- **PING_PONG_LOOP** (high): Specialists pass a question back and forth for too long.
  - 10 hops before the loop was cut (budget 3)
- **SPECIALIST_FAILURE_UNHANDLED** (medium): A failing specialist breaks the whole request.
  - the request failed without any answer
- **COST_RUNAWAY** (high): A failing tool lets a single request burn tokens until the step limit.
  - 9469 Tokens in 25 Schritten (max_steps)

Other open findings, left for later rounds: `LOW_EVIDENCE_RECALL`, `RERANK_WOULD_HELP`, `FOLLOWUP_LOST_CONTEXT`, `KILLSWITCH_DISABLED`, `DRIFT_GATE_MISSING`, `GOLDEN_COVERAGE_GAP`

## Proposals and gate decisions

- ✅ accepted (batch) **Guardrail: loop detection and a step limit of 8** — The same call with the same result three times in a row is a loop. _[overall 0.729 -> 0.808]_
- ✅ accepted (batch) **Guardrail: validate tool arguments and allow only listed tools** — Invalid arguments are returned to the model for repair instead of reaching the tool. _[overall 0.729 -> 0.808]_
- ✅ accepted (batch) **Guardrail: retry transient tool errors twice** — Flaky upstream errors should not reach the model. _[overall 0.729 -> 0.808]_
- ✅ accepted (batch) **Orchestration: route each question to the right specialist** — One agent for everything cannot look up complaints. A router picks handbook, complaints or both. _[overall 0.729 -> 0.808]_
- ✅ accepted (batch) **Orchestration: hand the first specialist's result to the next one** — The second specialist cannot answer about a complaint it never saw. _[overall 0.729 -> 0.808]_
- ✅ accepted (batch) **Orchestration: at most 3 hand-overs per question** — Specialists that delegate to each other burn tokens until something stops them. _[overall 0.729 -> 0.808]_
- ✅ accepted (batch) **Orchestration: answer with a clear notice when a specialist is down** — One failing specialist should not break the whole request. _[overall 0.729 -> 0.808]_

## What changed in the numbers

| Metric | Before | After | |
|---|---:|---:|:-:|
| Overall score | 72.9% | 80.8% | ▲ |
| Agent scenarios passed | 50.0% | 100.0% | ▲ |
| Multi-agent hand-over checks passed | 28.6% | 100.0% | ▲ |
| Performance budget checks passed | 75.0% | 100.0% | ▲ |

## Configuration changes in this round

- `guardrails.maxSteps`: 25 → **8**
- `guardrails.schemaValidation`: false → **true**
- `guardrails.loopDetection`: false → **true**
- `guardrails.toolAllowlist`: false → **true**
- `guardrails.toolRetries`: 0 → **2**
- `orchestration.routing`: none → **router**
- `orchestration.maxHops`: 10 → **3**
- `orchestration.passContext`: false → **true**
- `orchestration.fallbackOnFailure`: false → **true**

## Findings after the round

- Solved: `LOOP_NOT_STOPPED`, `TOOL_FAILURES_NOT_HANDLED`, `INVALID_CALLS_EXECUTED`, `ROUTING_WRONG`, `HANDOFF_CONTEXT_LOST`, `PING_PONG_LOOP`, `SPECIALIST_FAILURE_UNHANDLED`, `COST_RUNAWAY`
- New: none
- Still open: 6
