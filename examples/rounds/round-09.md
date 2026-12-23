# Round 9: golden

- Overall score 91.3% → 92.5% ▲
- Proposals from: the rules · mode offline
- Decisions: 1 accepted, 0 rejected

## Findings this round worked on

- **GOLDEN_COVERAGE_GAP** (medium): The golden set misses question categories or document sections, so regressions can hide there.
  - category unanswerable: 1/2
  - section 03-travel-documents > Replacement delivery
  - section 04-complaints > Recording

Other open findings, left for later rounds: `SUPERSEDED_DOCS_RETRIEVED`, `SEC_POISONED_CONTEXT`, `MULTIHOP_RECALL_LOW`

## Proposals and gate decisions

- ✅ accepted (batch) **Golden data: add synthetic dev cases for uncovered sections and categories** — Untested sections hide regressions. Synthetic cases go to dev only and need human review. _[overall 0.913 -> 0.925]_

## What changed in the numbers

| Metric | Before | After | |
|---|---:|---:|:-:|
| Overall score | 91.3% | 92.5% | ▲ |
| Golden-data quality checks passed | 60.0% | 100.0% | ▲ |

## Configuration changes in this round

- golden set: +8 synthetic dev cases (unreviewed, never in hold-out)

## Findings after the round

- Solved: `GOLDEN_COVERAGE_GAP`
- New: `HALLUCINATION_ON_UNANSWERABLE`, `GOLDEN_NEEDS_REVIEW`
- Still open: 5
