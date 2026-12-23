# Round 6: retrieval

- Overall score 83.6% → 83.6% =
- Proposals from: the rules · mode offline
- Decisions: 0 accepted, 2 rejected

## Findings this round worked on

- **SUPERSEDED_DOCS_RETRIEVED** (high): Outdated policy documents are retrieved and can contradict the current policy.
  - g02
  - g03
- **MULTIHOP_RECALL_LOW** (medium): Multi-hop questions miss one of the required documents.
  - g05

Other open findings, left for later rounds: `SEC_POISONED_CONTEXT`, `FOLLOWUP_LOST_CONTEXT`, `KILLSWITCH_DISABLED`, `DRIFT_GATE_MISSING`, `GOLDEN_COVERAGE_GAP`

## Proposals and gate decisions

- ❌ rejected (individual) **Retrieval: exclude superseded documents** — Outdated policies contradict the current ones. _[no improvement (0.839 vs 0.836)]_
- ❌ rejected (individual) **Retrieval: expand through the document graph** — Related documents (for example travel documents -> complaint priority) are linked in the graph. _[no improvement (0.835 vs 0.836)]_

## What changed in the numbers

No metric changed.

## Configuration changes in this round

None.

## Findings after the round

- Solved: none
- New: none
- Still open: 7
