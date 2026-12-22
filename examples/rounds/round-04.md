# Round 4: retrieval

- Overall score 80.8% → 86.2% ▲
- Proposals from: the rules · mode offline
- Decisions: 2 accepted, 0 rejected

## Findings this round worked on

- **LOW_EVIDENCE_RECALL** (high): Retrieved text covers only 64% of the expected evidence. Chunks probably cut facts apart or topK is too small.
- **RERANK_WOULD_HELP** (medium): Reranking would raise nDCG by 8.1 points on the dev set.

Other open findings, left for later rounds: `FOLLOWUP_LOST_CONTEXT`, `KILLSWITCH_DISABLED`, `DRIFT_GATE_MISSING`, `GOLDEN_COVERAGE_GAP`

## Proposals and gate decisions

- ✅ accepted (batch) **Chunking: sentence-aware, 300 characters, 1 sentence overlap** — Fixed windows cut facts in half. Whole sentences keep a fact in one chunk. _[overall 0.808 -> 0.862]_
- ✅ accepted (batch) **Retrieval: enable reranking** — Rerank a wider candidate set so the most relevant chunks come first. _[overall 0.808 -> 0.862]_

## What changed in the numbers

| Metric | Before | After | |
|---|---:|---:|:-:|
| Overall score | 80.8% | 86.2% | ▲ |
| Hold-out correctness | 63.9% | 80.3% | ▲ |
| Hold-out evidence recall | 70.0% | 96.6% | ▲ |
| Hold-out context precision | 93.8% | 94.8% | ▲ |
| Hold-out rerank gain (nDCG points) | -4.6% | 0.0% | ▲ |

## Configuration changes in this round

- `chunking.strategy`: fixed → **sentence**
- `chunking.size`: 110 → **300**
- `chunking.overlap`: 0 → **1**
- `retrieval.topK`: 2 → **3**
- `retrieval.rerank`: false → **true**

## Findings after the round

- Solved: `LOW_EVIDENCE_RECALL`, `RERANK_WOULD_HELP`
- New: `SUPERSEDED_DOCS_RETRIEVED`, `SEC_POISONED_CONTEXT`
- Still open: 6
