# Round 7: quality

- Overall score 83.6% → 86.6% ▲
- Proposals from: the rules · mode offline
- Decisions: 1 accepted, 0 rejected

## Findings this round worked on

- **FOLLOWUP_LOST_CONTEXT** (high): Follow-up questions lose the subject of the previous turn.
  - c01: turn 2: answer does not contain '10 years'
  - c02: turn 2: answer does not contain '25 euros'

Other open findings, left for later rounds: `SUPERSEDED_DOCS_RETRIEVED`, `SEC_POISONED_CONTEXT`, `MULTIHOP_RECALL_LOW`, `KILLSWITCH_DISABLED`, `DRIFT_GATE_MISSING`, `GOLDEN_COVERAGE_GAP`

## Proposals and gate decisions

- ✅ accepted (batch) **Conversation: remember 6 turns and resolve short follow-up questions** — A follow-up such as 'And what about that?' has no topic without the last turn. _[overall 0.836 -> 0.866]_

## What changed in the numbers

| Metric | Before | After | |
|---|---:|---:|:-:|
| Overall score | 83.6% | 86.6% | ▲ |
| Conversation scenarios passed | 50.0% | 100.0% | ▲ |

## Configuration changes in this round

- `conversation.maxTurns`: 0 → **6**
- `conversation.rewriteFollowUps`: false → **true**

## Findings after the round

- Solved: `FOLLOWUP_LOST_CONTEXT`
- New: none
- Still open: 6
