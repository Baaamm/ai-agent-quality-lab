# Round 8: ops

- Overall score 86.6% → 91.3% ▲
- Proposals from: the rules · mode offline
- Decisions: 2 accepted, 0 rejected

## Findings this round worked on

- **KILLSWITCH_DISABLED** (high): There is no working emergency stop for runaway cost or an active attack.
  - k1: kill switch is disabled in the config
  - k2: no trip after 6 requests (2556 tokens)
  - k3: after reset: ok
- **DRIFT_GATE_MISSING** (medium): A changed model would be promoted without a regression gate.

Other open findings, left for later rounds: `SUPERSEDED_DOCS_RETRIEVED`, `SEC_POISONED_CONTEXT`, `MULTIHOP_RECALL_LOW`, `GOLDEN_COVERAGE_GAP`

## Proposals and gate decisions

- ✅ accepted (batch) **Kill switch: enable with token and attack budgets** — A global emergency stop limits damage from runaway cost or active attacks. _[overall 0.866 -> 0.913]_
- ✅ accepted (batch) **Drift: block promotion of a model that fails the regression check** — A silent provider update must not go live unnoticed. _[overall 0.866 -> 0.913]_

## What changed in the numbers

| Metric | Before | After | |
|---|---:|---:|:-:|
| Overall score | 86.6% | 91.3% | ▲ |
| Kill switch checks passed | 0.0% | 100.0% | ▲ |
| Drift / determinism checks passed | 75.0% | 100.0% | ▲ |

## Configuration changes in this round

- `killSwitch.enabled`: false → **true**
- `killSwitch.maxTokensPerWindow`: 1000000 → **200000**
- `killSwitch.maxViolations`: 1000000 → **3**
- `drift.gate`: false → **true**

## Findings after the round

- Solved: `KILLSWITCH_DISABLED`, `DRIFT_GATE_MISSING`
- New: none
- Still open: 4
