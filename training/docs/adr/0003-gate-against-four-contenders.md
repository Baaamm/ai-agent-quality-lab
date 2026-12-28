# 0003: A gate against four contenders

**Status:** accepted

**Context.** A model that was trained is not automatically better. A good prompt, a few examples in the prompt, or the existing keyword rules may already be enough, and they cost nothing to train or to run.

**Decision.** The same test messages go to four contenders: the keyword rules, the base model without examples, the base model with a few examples, and the tuned model. Each gets an accuracy with a Wilson 95 % interval. The gate fails if the tuned accuracy is below 80 %, if the tuned model is worse than any of the other three, or if the answers of the merged model in Python and in Ollama agree on less than 90 % of the messages. `eval` then exits with an error and nothing changes in the bot.

**Consequences.** The test set has 29 messages derived from the existing travel bot cases (`rules` 11, `search` 10, `book` 6, `other` 2), so the intervals are wide and a difference of a few points means nothing. The 80 % and 90 % limits are defaults chosen for this experiment, not derived from data. The keyword rules alone reach 24 of 29 (82.8 %), so the comparison with the baselines is the limit that really binds. The Python-versus-Ollama check catches a wrong chat template in the export, which would otherwise silently degrade the model.
