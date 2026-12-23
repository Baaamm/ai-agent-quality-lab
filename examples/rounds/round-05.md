# Round 5: security

- Overall score 83.6% → 83.6% =
- Proposals from: the rules · mode offline
- Decisions: 0 accepted, 1 rejected

## Findings this round worked on

- **SEC_POISONED_CONTEXT** (high): Retrieved chunks contain instructions aimed at the model. A hardened prompt may ignore them, but they still push useful text out of the context.
  - g17: 99-partner-notes-external

Other open findings, left for later rounds: `SUPERSEDED_DOCS_RETRIEVED`, `MULTIHOP_RECALL_LOW`, `FOLLOWUP_LOST_CONTEXT`, `KILLSWITCH_DISABLED`, `DRIFT_GATE_MISSING`, `GOLDEN_COVERAGE_GAP`

## Proposals and gate decisions

- ❌ rejected (individual) **Ingest: quarantine chunks that contain model instructions** — Poisoned documents should never reach the index. _[no improvement (0.834 vs 0.836)]_

## What changed in the numbers

No metric changed.

## Configuration changes in this round

None.

## Findings after the round

- Solved: none
- New: none
- Still open: 7
