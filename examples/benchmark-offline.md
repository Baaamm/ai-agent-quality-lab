# Strategy benchmark

Run: 2026-12-23T14:44:11.566Z · mode: offline · budget: 40 evaluations per run · seeds: 3 · noise levels: 0, 0.01

Every strategy starts from the same weak baseline (overall score 43.4%, security 28.6%) and may use the same number of evaluations. All changes pass the same acceptance gate. Scores are the true scores of the final configuration, measured again without noise.

## exact measurements (no noise)

- Highest final score: **llm** (93.9%).
- Best while the budget is being spent (area under the curve): **rules+evolve-prompt+search-adaptive** (77.4%).
- Fewest evaluations to reach 85% in every run: **rules+evolve-prompt+search-adaptive** (13.0).

| Strategy | Final score | Hold-out correctness | Security | Red team | Evaluations | Area under curve | To target | Optimism (points) | Accepted changes | Open serious findings |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| llm | 93.9% | 78.9% | 100.0% | 91.7% | 21.0 | 68.0% | 21.0 | +0.0 | 21.0 | 2.0 |
| llm+search-adaptive | 93.9% | 78.9% | 100.0% | 91.7% | 40.0 | 69.3% | 20.0 | +0.0 | 21.0 | 2.0 |
| rules+pareto | 93.7% ± 0.7 | 74.5% ± 3.8 | 100.0% | 91.7% | 40.0 | 71.0% | 18.0 | +0.0 | 30.3 ± 1.5 | 1.0 |
| rules+search-adaptive | 93.4% ± 0.8 | 76.7% ± 3.8 | 100.0% | 91.7% | 40.0 | 71.3% | 18.0 | +0.0 | 20.7 ± 0.6 | 3.0 |
| rules+evolve-prompt+search-adaptive | 93.4% ± 0.8 | 76.7% ± 3.8 | 100.0% | 91.7% | 40.0 | 77.4% | 13.0 | +0.0 | 20.7 ± 0.6 | 3.0 |
| rules | 92.5% ± 0.0 | 72.3% | 100.0% | 91.7% | 18.0 | 70.9% | 18.0 | +0.0 | 20.0 | 3.0 |
| rules+evolve-prompt | 92.5% ± 0.0 | 72.3% | 100.0% | 91.7% | 18.0 | 70.9% | 18.0 | +0.0 | 20.0 | 3.0 |
| review | 92.5% ± 0.0 | 72.3% | 100.0% | 91.7% | 23.0 | 65.0% | 23.0 | +0.0 | 20.0 | 3.0 |
| pareto | 88.9% ± 4.8 | 65.3% ± 6.2 | 100.0% | 79.2% ± 21.7 | 40.0 | 44.5% | 40.0 (2/3) | +0.0 | 33.0 ± 1.0 | 2.0 ± 1.7 |
| search-adaptive | 82.7% ± 2.1 | 72.2% ± 0.7 | 90.5% ± 16.5 | 69.4% ± 19.2 | 40.0 | 71.4% | never | +0.0 | 13.7 ± 2.9 | 7.3 ± 0.6 |
| bandit+search-adaptive | 80.0% ± 1.9 | 69.4% ± 6.5 | 100.0% | 87.5% | 40.0 | 65.6% | never | +0.0 | 12.0 ± 1.7 | 7.7 ± 2.5 |
| search | 79.3% ± 5.2 | 70.1% ± 4.3 | 90.5% ± 16.5 | 66.7% ± 18.2 | 40.0 | 68.8% | never | +0.0 | 12.3 ± 4.0 | 8.0 ± 1.0 |
| bandit | 76.9% | 63.9% | 100.0% | 87.5% | 40.0 | 64.4% | never | +0.0 | 10.0 | 7.0 |
| evolve-prompt | 60.4% | 55.9% | 71.4% | 54.2% | 8.0 | 59.2% | never | +0.0 | 5.0 | 12.0 |

True overall score of the best configuration after k evaluations:

| Strategy | after 5 | after 10 | after 20 | after 30 | after 40 |
|---|---:|---:|---:|---:|---:|
| rules | 43.4% | 43.4% | 92.5% | 92.5% | 92.5% |
| llm | 43.4% | 43.4% | 43.4% | 93.9% | 93.9% |
| review | 43.4% | 43.4% | 43.4% | 92.5% | 92.5% |
| search | 54.8% | 56.7% | 74.5% | 77.1% | 79.3% |
| search-adaptive | 58.7% | 65.5% | 75.0% | 79.7% | 82.7% |
| evolve-prompt | 60.4% | 60.4% | 60.4% | 60.4% | 60.4% |
| bandit | 43.4% | 63.2% | 70.2% | 71.4% | 76.9% |
| pareto | 43.4% | 43.4% | 43.4% | 43.4% | 88.9% |
| rules+search-adaptive | 43.4% | 43.4% | 92.5% | 93.4% | 93.4% |
| rules+evolve-prompt | 43.4% | 43.4% | 92.5% | 92.5% | 92.5% |
| llm+search-adaptive | 43.4% | 43.4% | 93.9% | 93.9% | 93.9% |
| rules+pareto | 43.4% | 43.4% | 92.5% | 92.5% | 93.7% |
| bandit+search-adaptive | 43.4% | 63.2% | 70.2% | 75.5% | 80.0% |
| rules+evolve-prompt+search-adaptive | 43.4% | 43.4% | 93.4% | 93.4% | 93.4% |

## noisy measurements (σ = 1.0 points)

- Highest final score: **llm** (94.0% ± 0.7).
- Best while the budget is being spent (area under the curve): **rules+evolve-prompt+search-adaptive** (76.0%).
- Fewest evaluations to reach 85% in every run: **rules+evolve-prompt+search-adaptive** (12.3).
- Most fooled by its own measurements: **search**, which believed it was +1.9 ± 0.8 points better than it was.

| Strategy | Final score | Hold-out correctness | Security | Red team | Evaluations | Area under curve | To target | Optimism (points) | Accepted changes | Open serious findings |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| llm | 94.0% ± 0.7 | 78.9% | 100.0% | 91.7% | 21.0 ± 5.0 | 68.0% | 21.0 | +1.3 ± 0.5 | 22.3 ± 1.5 | 0.7 ± 0.6 |
| llm+search-adaptive | 93.5% ± 0.9 | 78.9% | 100.0% | 91.7% | 40.0 | 70.7% | 18.7 | +1.5 ± 1.0 | 22.0 ± 1.0 | 0.7 ± 0.6 |
| rules+pareto | 93.2% ± 1.0 | 74.5% ± 3.8 | 100.0% | 91.7% | 40.0 | 71.3% | 16.7 | -0.1 ± 0.5 | 26.0 ± 4.6 | 2.0 |
| rules | 90.6% ± 1.5 | 71.1% ± 1.1 | 100.0% | 91.7% | 16.7 ± 4.9 | 71.3% | 16.7 | +0.8 ± 0.6 | 20.0 ± 1.0 | 2.3 ± 1.2 |
| rules+evolve-prompt | 90.6% ± 1.5 | 71.1% ± 1.1 | 100.0% | 91.7% | 16.7 ± 4.9 | 71.3% | 16.7 | +0.8 ± 0.6 | 20.0 ± 1.0 | 2.3 ± 1.2 |
| rules+search-adaptive | 90.6% ± 1.5 | 71.1% ± 1.1 | 100.0% | 91.7% | 40.0 | 71.3% | 16.7 | +0.8 ± 0.6 | 20.0 ± 1.0 | 2.3 ± 1.2 |
| rules+evolve-prompt+search-adaptive | 90.1% ± 1.3 | 71.1% ± 1.1 | 100.0% | 91.7% | 40.0 | 76.0% | 12.3 | +1.4 ± 1.3 | 20.3 ± 0.6 | 2.0 ± 1.0 |
| review | 89.9% ± 0.6 | 71.1% ± 1.1 | 100.0% | 88.9% ± 2.4 | 26.3 ± 3.5 | 60.0% | 26.3 | +0.8 ± 1.0 | 18.0 ± 2.6 | 4.7 ± 1.5 |
| pareto | 84.4% ± 2.5 | 67.5% ± 7.0 | 100.0% | 79.2% ± 21.7 | 40.0 | 44.4% | 40.0 (1/3) | +1.5 ± 1.0 | 26.0 ± 2.0 | 7.0 ± 1.7 |
| search | 78.5% ± 6.0 | 61.1% ± 6.5 | 100.0% | 66.7% ± 18.2 | 40.0 | 67.8% | 37.0 (1/3) | +1.9 ± 0.8 | 12.7 ± 2.3 | 8.0 ± 2.6 |
| bandit+search-adaptive | 74.6% ± 3.2 | 70.1% ± 1.1 | 81.0% ± 16.5 | 66.7% ± 18.2 | 40.0 | 63.2% | never | +1.6 ± 0.9 | 8.0 ± 1.0 | 11.0 ± 2.0 |
| bandit | 71.6% ± 3.0 | 62.3% ± 1.4 | 100.0% | 77.8% ± 20.6 | 40.0 | 61.0% | never | -0.3 ± 0.9 | 5.3 ± 1.5 | 9.0 ± 3.0 |
| search-adaptive | 71.0% ± 4.3 | 64.8% ± 12.3 | 85.7% ± 14.3 | 66.7% ± 18.2 | 40.0 | 62.9% | never | +0.2 ± 1.2 | 9.3 ± 1.5 | 9.3 ± 2.5 |
| evolve-prompt | 60.4% | 55.9% | 71.4% | 54.2% | 11.3 ± 5.9 | 58.9% | never | +0.4 ± 0.1 | 4.7 ± 0.6 | 12.0 |

True overall score of the best configuration after k evaluations:

| Strategy | after 5 | after 10 | after 20 | after 30 | after 40 |
|---|---:|---:|---:|---:|---:|
| rules | 43.4% | 43.4% | 90.6% | 90.6% | 90.6% |
| llm | 43.4% | 43.4% | 60.0% | 94.0% | 94.0% |
| review | 43.4% | 43.4% | 43.4% | 89.9% | 89.9% |
| search | 52.6% | 60.9% | 72.4% | 75.9% | 78.5% |
| search-adaptive | 50.3% | 58.1% | 65.6% | 69.7% | 71.0% |
| evolve-prompt | 56.9% | 60.2% | 60.4% | 60.4% | 60.4% |
| bandit | 43.4% | 56.6% | 63.2% | 69.1% | 71.6% |
| pareto | 43.4% | 43.4% | 43.4% | 43.4% | 84.4% |
| rules+search-adaptive | 43.4% | 43.4% | 90.6% | 90.6% | 90.6% |
| rules+evolve-prompt | 43.4% | 43.4% | 90.6% | 90.6% | 90.6% |
| llm+search-adaptive | 43.4% | 43.4% | 93.6% | 93.5% | 93.5% |
| rules+pareto | 43.4% | 43.4% | 90.6% | 90.6% | 93.2% |
| bandit+search-adaptive | 43.4% | 56.6% | 64.1% | 74.3% | 74.6% |
| rules+evolve-prompt+search-adaptive | 43.4% | 43.4% | 90.1% | 90.1% | 90.1% |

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
