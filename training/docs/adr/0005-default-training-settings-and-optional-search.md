# 0005: Default training settings, parameter search as an optional step

**Status:** accepted, updated on 2026-12-30 (the search was added)

**Context.** Settings such as the learning rate, the LoRA rank or the number of epochs change the result, and nobody knows the best values in advance. Professional teams compare many runs and pick the best on validation data. Here the data is small: after the split there are 136 training, 24 validation and 29 test messages. The real model has not been trained yet, so there is no first result and no known run time on a CPU.

**Decision.** `make train` does one run with fixed defaults. The defaults are typical starting values for LoRA, not tuned ones: learning rate 0.0002, 3 epochs, batch size 8, LoRA rank 16, alpha 32, dropout 0.05, maximum length 512, seed 42, base model SmolLM2-360M-Instruct. All of them are command line options of `train.py`. `make tune` searches learning rate, LoRA rank, dropout and epochs with Optuna in 20 training runs. It is a separate step that the pipeline does not run. Every run writes its settings, its loss and its adapter to MLflow, so runs can be compared side by side.

**Consequences.** There is no claim that the defaults or the found values are good for this task. A search on 24 validation messages can mostly pick the setting that happens to fit those 24, and 29 test messages are too few to show small differences. A search costs 20 times the run time of one training. Choose on the validation data and use the test set once at the end. Trust the search more after more and more varied data. The base model is a parameter too (`BASE_HF`, `BASE_OLLAMA`); a comparison with another small model, such as a Qwen model of similar size, is possible with the same data and the same test, and has not been run.

**First run (2026-12-30).** With the defaults the tuned model got 21 of 29 test messages right and failed the gate. A search with 15 runs chose learning rate 0.00037, rank 16, dropout 0.028 and 5 epochs, which got 29 of 29. The test set was seen before the search was started, so this number is optimistic. The defaults in `train.py` were not changed.
