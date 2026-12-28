# 0005: Default training settings, no parameter search yet

**Status:** accepted

**Context.** Settings such as the learning rate, the LoRA rank or the number of epochs change the result, and nobody knows the best values in advance. Professional teams compare many runs and pick the best on validation data. Here the data is small: after the split there are 136 training, 24 validation and 29 test messages. The real model has not been trained yet, so there is no first result and no known run time on a CPU.

**Decision.** One run with fixed defaults, no search. The defaults are typical starting values for LoRA, not tuned ones: learning rate 0.0002, 3 epochs, batch size 8, LoRA rank 16, alpha 32, dropout 0.05, maximum length 512, seed 42, base model SmolLM2-360M-Instruct. All of them are command line options of `train.py`, so a later run can change any of them. Every run writes its settings, its loss and its adapter to MLflow, so runs can be compared side by side.

**Consequences.** There is no claim that these values are good for this task. A search on 24 validation messages would mostly pick the setting that happens to fit those 24, and 29 test messages are too few to show small differences. Revisit after the first real run and after more and more varied data. A search can then be a simple loop over a few values, or a tool such as Optuna, with every run logged to MLflow. Choose on the validation data and use the test set once at the end. The base model is a parameter too (`BASE_HF`, `BASE_OLLAMA`); a comparison with another small model, such as a Qwen model of similar size, is possible with the same data and the same test, and has not been run.
