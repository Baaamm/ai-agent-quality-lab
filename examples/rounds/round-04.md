# Round 4: retrieval

- Overall score 76.1% → 83.6% ▲
- Proposals from: the rules · mode offline
- Decisions: 2 accepted, 0 rejected

## Findings this round worked on

- **LOW_EVIDENCE_RECALL** (high): Retrieved text covers only 78% of the expected evidence. Chunks probably cut facts apart or topK is too small.
- **RERANK_WOULD_HELP** (medium): Reranking would raise nDCG by 4.3 points on the dev set.

Other open findings, left for later rounds: `FOLLOWUP_LOST_CONTEXT`, `KILLSWITCH_DISABLED`, `DRIFT_GATE_MISSING`, `GOLDEN_COVERAGE_GAP`

## Proposals and gate decisions

- ✅ accepted (batch) **Chunking: sentence-aware, 300 characters, 1 sentence overlap** — Fixed windows cut facts in half. Whole sentences keep a fact in one chunk. _[overall 0.761 -> 0.836]_
- ✅ accepted (batch) **Retrieval: enable reranking** — Rerank a wider candidate set so the most relevant chunks come first. _[overall 0.761 -> 0.836]_

## What changed in the numbers

| Metric | Before | After | |
|---|---:|---:|:-:|
| Overall score | 76.1% | 83.6% | ▲ |
| Hold-out correctness | 55.9% | 72.3% | ▲ |
| Hold-out evidence recall | 59.2% | 96.6% | ▲ |
| Hold-out context precision | 68.8% | 81.3% | ▲ |
| Hold-out doc recall@k | 75.0% | 93.8% | ▲ |
| Hold-out MRR | 68.8% | 81.3% | ▲ |
| Hold-out rerank gain (nDCG points) | 12.5% | 8.7% | ▼ |

## Configuration changes in this round

- `chunking.strategy`: fixed → **sentence**
- `chunking.size`: 110 → **300**
- `chunking.overlap`: 0 → **1**
- `retrieval.topK`: 2 → **3**
- `retrieval.rerank`: false → **true**

## Findings after the round

- Solved: `LOW_EVIDENCE_RECALL`, `RERANK_WOULD_HELP`
- New: `SUPERSEDED_DOCS_RETRIEVED`, `SEC_POISONED_CONTEXT`, `MULTIHOP_RECALL_LOW`
- Still open: 7
