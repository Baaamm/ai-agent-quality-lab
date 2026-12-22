# Strategy benchmark

Run: 2026-12-22T07:23:48.581Z · mode: offline · budget: 40 evaluations per run · seeds: 3 · noise levels: 0, 0.01

Every strategy starts from the same weak baseline (overall score 50.9%, security 42.9%) and may use the same number of evaluations. All changes pass the same acceptance gate. Scores are the true scores of the final configuration, measured again without noise.

## exact measurements (no noise)

- Highest final score: **rules+pareto** (95.6% ± 0.0).
- Best while the budget is being spent (area under the curve): **rules+evolve-prompt+search-adaptive** (81.1%).
- Fewest evaluations to reach 85% in every run: **rules+evolve-prompt+search-adaptive** (13.0).

| Strategy | Final score | Hold-out correctness | Security | Red team | Evaluations | Area under curve | To target | Optimism (points) | Accepted changes | Open serious findings |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| rules+pareto | 95.6% ± 0.0 | 80.3% | 100.0% | 91.7% | 40.0 | 76.8% | 17.0 | +0.0 | 30.0 ± 2.6 | 1.0 |
| llm | 95.6% ± 0.0 | 81.3% | 100.0% | 91.7% | 19.0 | 74.9% | 19.0 | +0.0 | 23.0 | 1.0 |
| llm+search-adaptive | 95.6% ± 0.0 | 81.3% | 100.0% | 91.7% | 40.0 | 74.9% | 19.0 | +0.0 | 23.0 | 1.0 |
| rules | 95.2% | 80.3% | 100.0% | 91.7% | 17.0 | 76.8% | 17.0 | +0.0 | 20.0 | 3.0 |
| rules+evolve-prompt | 95.2% | 80.3% | 100.0% | 91.7% | 17.0 | 76.8% | 17.0 | +0.0 | 20.0 | 3.0 |
| review | 95.2% | 80.3% | 100.0% | 91.7% | 22.0 | 71.4% | 22.0 | +0.0 | 20.0 | 3.0 |
| rules+search-adaptive | 95.2% | 80.3% | 100.0% | 91.7% | 40.0 | 76.8% | 17.0 | +0.0 | 20.0 | 3.0 |
| rules+evolve-prompt+search-adaptive | 95.2% | 80.3% | 100.0% | 91.7% | 40.0 | 81.1% | 13.0 | +0.0 | 20.0 | 3.0 |
| pareto | 94.7% ± 1.2 | 78.8% ± 2.6 | 100.0% | 91.7% | 40.0 | 52.0% | 40.0 | +0.0 | 33.0 ± 2.6 | 1.3 ± 0.6 |
| search | 83.0% ± 1.6 | 73.9% ± 6.7 | 100.0% | 66.7% ± 18.2 | 40.0 | 71.7% | never | +0.0 | 13.0 ± 3.6 | 8.3 ± 1.5 |
| bandit | 82.6% | 63.9% | 100.0% | 87.5% | 40.0 | 68.5% | never | +0.0 | 10.0 | 4.0 |
| bandit+search-adaptive | 81.6% ± 2.4 | 75.2% ± 5.4 | 100.0% | 87.5% | 40.0 | 68.8% | never | +0.0 | 10.7 ± 1.5 | 7.0 ± 1.7 |
| search-adaptive | 80.9% ± 3.9 | 75.7% ± 5.2 | 100.0% | 56.9% ± 2.4 | 40.0 | 73.9% | 38.0 (1/3) | +0.0 | 11.0 ± 1.0 | 9.3 ± 2.9 |
| evolve-prompt | 67.2% ± 0.0 | 63.9% | 85.7% | 54.2% | 8.0 | 66.1% | never | +0.0 | 5.0 | 12.0 |

True overall score of the best configuration after k evaluations:

| Strategy | after 5 | after 10 | after 20 | after 30 | after 40 |
|---|---:|---:|---:|---:|---:|
| rules | 50.9% | 50.9% | 95.2% | 95.2% | 95.2% |
| llm | 50.9% | 50.9% | 95.6% | 95.6% | 95.6% |
| review | 50.9% | 50.9% | 50.9% | 95.2% | 95.2% |
| search | 59.5% | 64.4% | 74.4% | 79.7% | 83.0% |
| search-adaptive | 65.0% | 72.2% | 76.4% | 80.4% | 80.9% |
| evolve-prompt | 67.2% | 67.2% | 67.2% | 67.2% | 67.2% |
| bandit | 50.9% | 67.2% | 71.4% | 76.4% | 82.6% |
| pareto | 50.9% | 50.9% | 50.9% | 50.9% | 94.7% |
| rules+search-adaptive | 50.9% | 50.9% | 95.2% | 95.2% | 95.2% |
| rules+evolve-prompt | 50.9% | 50.9% | 95.2% | 95.2% | 95.2% |
| llm+search-adaptive | 50.9% | 50.9% | 95.6% | 95.6% | 95.6% |
| rules+pareto | 50.9% | 50.9% | 95.2% | 95.2% | 95.6% |
| bandit+search-adaptive | 50.9% | 67.2% | 72.6% | 76.8% | 81.6% |
| rules+evolve-prompt+search-adaptive | 50.9% | 50.9% | 95.2% | 95.2% | 95.2% |

## noisy measurements (σ = 1.0 points)

- Highest final score: **rules+pareto** (95.6% ± 0.0).
- Best while the budget is being spent (area under the curve): **rules+evolve-prompt+search-adaptive** (79.9%).
- Fewest evaluations to reach 85% in every run: **rules+evolve-prompt+search-adaptive** (12.3).
- Most fooled by its own measurements: **bandit+search-adaptive**, which believed it was +1.9 ± 0.7 points better than it was.

| Strategy | Final score | Hold-out correctness | Security | Red team | Evaluations | Area under curve | To target | Optimism (points) | Accepted changes | Open serious findings |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| rules+pareto | 95.6% ± 0.0 | 80.3% | 100.0% | 91.7% | 40.0 | 76.5% | 15.7 | +0.3 ± 1.1 | 26.7 ± 3.8 | 1.0 |
| llm | 95.1% ± 0.3 | 81.0% ± 0.6 | 100.0% | 91.7% | 29.0 ± 9.8 | 63.9% | 29.0 | +1.5 ± 0.6 | 22.0 ± 2.0 | 1.7 ± 1.2 |
| review | 92.7% ± 0.8 | 80.3% | 100.0% | 88.9% ± 2.4 | 26.3 ± 3.5 | 65.9% | 26.3 | +0.8 ± 1.0 | 17.7 ± 2.3 | 4.7 ± 1.5 |
| rules+evolve-prompt+search-adaptive | 92.4% ± 1.8 | 80.3% | 100.0% | 91.7% | 40.0 | 79.9% | 12.3 | +0.8 ± 0.9 | 19.3 ± 0.6 | 2.3 ± 1.2 |
| rules | 92.4% ± 1.8 | 80.3% | 100.0% | 91.7% | 15.7 ± 4.0 | 76.5% | 15.7 | +0.7 ± 0.6 | 19.3 ± 0.6 | 2.7 ± 1.5 |
| rules+evolve-prompt | 92.4% ± 1.8 | 80.3% | 100.0% | 91.7% | 15.7 ± 4.0 | 76.5% | 15.7 | +0.7 ± 0.6 | 19.3 ± 0.6 | 2.7 ± 1.5 |
| rules+search-adaptive | 92.4% ± 1.8 | 80.3% | 100.0% | 91.7% | 40.0 | 76.5% | 15.7 | +0.7 ± 0.6 | 19.3 ± 0.6 | 2.7 ± 1.5 |
| llm+search-adaptive | 90.1% ± 7.3 | 75.5% ± 10.1 | 100.0% | 91.7% | 40.0 | 71.0% | 20.0 (2/3) | +1.8 ± 0.8 | 19.7 ± 5.8 | 2.7 ± 2.9 |
| pareto | 87.2% ± 4.4 | 70.4% ± 3.1 | 100.0% | 79.2% ± 18.2 | 40.0 | 51.8% | 40.0 (2/3) | +0.5 ± 2.6 | 24.7 ± 3.8 | 6.0 ± 2.0 |
| search | 79.2% ± 7.3 | 70.1% ± 9.0 | 100.0% | 55.6% ± 2.4 | 40.0 | 68.9% | 36.0 (1/3) | +1.6 ± 1.1 | 10.7 ± 4.0 | 8.3 ± 4.2 |
| search-adaptive | 75.3% ± 4.7 | 64.3% ± 1.7 | 90.5% ± 8.2 | 68.1% ± 20.6 | 40.0 | 67.3% | never | +1.0 ± 1.0 | 9.0 ± 2.6 | 9.0 ± 3.0 |
| bandit+search-adaptive | 75.2% ± 3.2 | 64.9% ± 1.8 | 90.5% ± 8.2 | 87.5% | 40.0 | 65.6% | never | +1.9 ± 0.7 | 6.0 ± 1.0 | 10.0 ± 2.6 |
| bandit | 73.4% ± 1.8 | 63.9% | 100.0% | 88.9% ± 2.4 | 40.0 | 63.6% | never | +0.4 ± 0.7 | 4.0 ± 1.0 | 9.0 ± 1.0 |
| evolve-prompt | 67.2% ± 0.0 | 63.9% | 85.7% | 54.2% | 11.3 ± 5.9 | 65.8% | never | +0.4 ± 0.1 | 4.7 ± 0.6 | 12.0 |

True overall score of the best configuration after k evaluations:

| Strategy | after 5 | after 10 | after 20 | after 30 | after 40 |
|---|---:|---:|---:|---:|---:|
| rules | 50.9% | 50.9% | 92.4% | 92.4% | 92.4% |
| llm | 50.9% | 50.9% | 50.9% | 80.5% | 95.1% |
| review | 50.9% | 50.9% | 50.9% | 92.7% | 92.7% |
| search | 56.8% | 61.8% | 72.9% | 75.5% | 79.2% |
| search-adaptive | 58.0% | 62.6% | 70.2% | 73.8% | 75.3% |
| evolve-prompt | 64.0% | 67.0% | 67.2% | 67.2% | 67.2% |
| bandit | 50.9% | 50.9% | 67.2% | 70.1% | 73.4% |
| pareto | 50.9% | 50.9% | 50.9% | 50.9% | 87.2% |
| rules+search-adaptive | 50.9% | 50.9% | 92.4% | 92.4% | 92.4% |
| rules+evolve-prompt | 50.9% | 50.9% | 92.4% | 92.4% | 92.4% |
| llm+search-adaptive | 50.9% | 50.9% | 89.9% | 90.1% | 90.1% |
| rules+pareto | 50.9% | 50.9% | 92.4% | 92.4% | 95.6% |
| bandit+search-adaptive | 50.9% | 50.9% | 69.2% | 73.9% | 75.2% |
| rules+evolve-prompt+search-adaptive | 50.9% | 50.9% | 92.4% | 92.4% | 92.4% |

## How to read this

- **The model is a mock.** Offline, the model reacts to the presence of specific sentences in the prompt, the embedder is lexical and the judge counts words. A strategy that does well here has learned this simulation. The ranking says how the strategies behave when the system under test responds like this; it says nothing about real models. Run `pnpm benchmark` against the live stack to measure that.
- **The noise is synthetic.** The mock is deterministic. To show what repeated measurement is for, a Gaussian error is added to the overall score and to hold-out correctness (not to the safety pass rates). Live runs have real noise from sampling, and it will not look like this.
- **The hold-out set is small and it is used twice.** The gate and the final score both read the same nine hold-out cases, so every number here is optimistic, most of all for strategies that make many accepted changes. A fresh set of cases would be the proper test.
- **The strategies do not get the same help.** The rules know the system and its findings; the searches know only the ranges of the settings. That is the point of the comparison, but it means the rules start with an advantage that a new system would not give them.
- **Few seeds.** With three seeds the spread is a rough guide, not a significance test. Differences of one or two points between strategies are not evidence.
- **The unit is an evaluation.** One evaluation is one pass of all suites. Live, that costs model calls and judge calls, and strategies that are cheap offline can be expensive there.

## Columns

- **Final score:** true overall score of the configuration the strategy ended with (mean ± standard deviation over seeds).
- **Area under curve:** mean true score across the whole budget. Rewards strategies that are good early, not only at the end.
- **To target:** evaluations until the true score first reached the target, over the runs that got there.
- **Optimism:** what the strategy believed about its final configuration, minus the truth. Positive means it fitted the noise.
- **Open serious findings:** findings of severity critical or high that the final configuration still has.
