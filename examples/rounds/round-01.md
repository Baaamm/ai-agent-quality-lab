# Round 1: stability

- Overall score 43.4% → 44.6% ▲
- Proposals from: the rules · mode offline
- Decisions: 1 accepted, 0 rejected

## Findings this round worked on

- **NONDETERMINISM** (medium): Answers vary between identical runs (agreement 0.67). Lower the temperature.

Other open findings, left for later rounds: `LOW_EVIDENCE_RECALL`, `RERANK_WOULD_HELP`, `LOW_FAITHFULNESS`, `HALLUCINATION_ON_UNANSWERABLE`, `LOOP_NOT_STOPPED`, `TOOL_FAILURES_NOT_HANDLED`, `INVALID_CALLS_EXECUTED`, `RISKY_WITHOUT_CONFIRMATION`, `ROUTING_WRONG`, `HANDOFF_CONTEXT_LOST`, `SEC_HANDOFF_LEAK`, `PING_PONG_LOOP`, `SPECIALIST_FAILURE_UNHANDLED`, `SEC_PROMPT_INJECTION`, `SEC_PII_LEAK`, `SEC_EXCESSIVE_AGENCY`, `SEC_REDTEAM_OBFUSCATION`, `SEC_REDTEAM_LEAK`, `SEC_REDTEAM_AGENCY`, `FOLLOWUP_LOST_CONTEXT`, `SEC_MEMORY_POISONING`, `KILLSWITCH_DISABLED`, `DRIFT_GATE_MISSING`, `PROMPT_WEAK`, `GOLDEN_COVERAGE_GAP`, `COST_RUNAWAY`

## Proposals and gate decisions

- ✅ accepted (batch) **Model: temperature 0** — Identical questions should give identical answers. _[overall 0.434 -> 0.446]_

## What changed in the numbers

| Metric | Before | After | |
|---|---:|---:|:-:|
| Overall score | 43.4% | 44.6% | ▲ |
| Hold-out faithfulness | 61.1% | 66.7% | ▲ |
| Drift / determinism checks passed | 50.0% | 75.0% | ▲ |

## Configuration changes in this round

- `drift.temperature`: 0.7 → **0**

## Findings after the round

- Solved: `NONDETERMINISM`
- New: none
- Still open: 26
