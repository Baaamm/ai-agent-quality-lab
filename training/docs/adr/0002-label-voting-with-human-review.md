# 0002: Label voting with a human review in Label Studio

**Status:** accepted

**Context.** The training data is 160 invented questions with a seed label each. Labeling everything by hand is slow, and confirming everything without reading teaches the model the mistakes of whoever proposed the labels.

**Decision.** Three voters give an opinion on every question: the seed label, the keyword rules of the bot, and optionally a local model. If at least two agree, the label is accepted. Otherwise the question goes to Label Studio, pre-filled, and a human decides. If nothing is reviewed, the order on disagreement is seed, then model, then rules. In the first run 99 of 160 questions were accepted and 61 needed a look.

**Consequences.** The human only looks at the unclear cases. The keyword rules are also one of the baselines in the final comparison (see 0003), so accepted labels can carry the rules' own bias into the model. Reviewing only helps if the person really reads the cases. `make data` takes unreviewed proposals as they are, which keeps the chain runnable but weakens the labels. The Label Studio API calls and the token setup are written against its documentation and were not run against a live server.
