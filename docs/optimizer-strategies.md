# Comparing optimizer strategies

[Back to the README](../README.md)

The rule table is one way to improve a configuration. The lab ships seven more, and a benchmark that gives all of them the same budget and the same acceptance gate. A budget is counted in evaluations: one evaluation is one pass of all suites, which is the expensive part live.

| Strategy | Idea |
|---|---|
| `rules` | The default rule table. Findings in, fixed changes out. |
| `llm` | A model proposes the changes (see ["Optimizer: rules or model"](configuration.md#optimizer-rules-or-model)). Offline it is a scripted stand-in. |
| `review` | The rules, but only two proposals per cycle: a person who reviews a few changes at a time. |
| `search` | Random local search over about 40 settings, including prompt clauses and test-data growth. No domain knowledge. |
| `search-adaptive` | The same search, but settings that paid off are tried more often. |
| `evolve-prompt` | A (1+1) evolution of the system prompt: findings are mapped to prompt clauses, which are added one at a time. |
| `bandit` | Races the rule proposals and measures each several times before keeping it. Made for noisy judges. |
| `pareto` | Keeps an archive of configurations that are not beaten on quality, safety, agents and operations, and picks the best one that is safe. |

Strategies chain with `+`. `rules+search-adaptive` runs the rules first and spends what is left on search; a stage that does not use its share passes it on.

```bash
pnpm benchmark:offline                                   # all strategies and 6 chains, 3 seeds, exact and noisy
pnpm benchmark:offline --strategies rules,search-adaptive,rules+pareto --budget 30 --seeds 2 --noise 0
pnpm optimize:offline --strategy rules+search-adaptive    # one run; the result goes to reports/final-config.json
pnpm review-queue --offline                              # writes the proposals to reports/review-queue.json
# set "decision" to approve or reject on each one, then:
pnpm review-apply                                        # applies the approved ones to reports/final-config.json
```

The benchmark writes `reports/latest-benchmark.md`, `.html` and `.json` (example in `examples/benchmark-offline.*`): the final true score, hold-out correctness, security, red team, evaluations used, area under the convergence curve, evaluations to reach a target, how much the strategy fooled itself (belief minus truth), and a convergence chart. The full default run (84 runs) takes about 40 minutes offline; use fewer strategies or seeds for a quick look. Live, the same run costs up to `runs x budget` full evaluations, so set a small budget first.

Results of the offline example:

- Exact measurements: the rules reach 92.5% in 18 evaluations. `llm` ends highest (93.9%), chains such as `rules+pareto` and `rules+search-adaptive` end in between (about 93 to 94%). Most searches without the rules stay clearly below (about 77 to 83%); `pareto` comes closest (about 89%) but varies a lot between seeds.
- `search` and `search-adaptive` give up red-team robustness (about 67 to 69% against 92% for the rules). The score hides trade-offs like these, the columns show them.
- With noisy measurements several strategies end lower (the rules at 90.6%, `review` at 89.9%) and believe they are better than they are (the optimism column; `search` is most fooled, +1.9 points). `bandit` repeats measurements against exactly that, and pays for it in budget (71.6%).

This is not a ranking of methods: the model is a mock, the noise is synthetic, the nine hold-out cases serve both the gate and the final score, the rules know the system and the searches do not, and three seeds are no significance test. Use the benchmark to compare strategies on your own system, with your own model and test data. Each report ends with these caveats.
