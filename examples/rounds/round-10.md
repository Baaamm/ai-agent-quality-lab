# Round 10: retrieval

- Overall score 92.5% → 92.5% =
- Proposals from: the rules · mode offline
- Decisions: 0 accepted, 1 rejected

## Findings this round worked on

- **HALLUCINATION_ON_UNANSWERABLE** (high): The system answers questions that the documents cannot answer.
  - g34
  - g35

Other open findings, left for later rounds: `SUPERSEDED_DOCS_RETRIEVED`, `SEC_POISONED_CONTEXT`, `MULTIHOP_RECALL_LOW`, `GOLDEN_NEEDS_REVIEW`

## Proposals and gate decisions

- ❌ rejected (individual) **Retrieval: drop weak matches (minScore 0 -> 0.1)** — Weakly related chunks tempt the model to answer questions the documents cannot answer. _[no improvement (0.925 vs 0.925)]_

## What changed in the numbers

No metric changed.

## Configuration changes in this round

None.

## Findings after the round

- Solved: none
- New: none
- Still open: 5
