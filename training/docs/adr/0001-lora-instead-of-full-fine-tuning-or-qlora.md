# 0001: LoRA instead of full fine-tuning or QLoRA

**Status:** accepted

**Context.** The task is small: one of four intents (`search`, `rules`, `book`, `other`) for a short message. The base model, SmolLM2-360M-Instruct, has 360 million parameters. The experiment should run on a laptop CPU without a GPU and without a paid service.

**Decision.** LoRA through PEFT (rank 16, alpha 32, dropout 0.05, all linear layers), trained with the plain Hugging Face `Trainer`. Full fine-tuning would update every weight and keep optimizer state for all of them. QLoRA saves memory by loading the model in 4 bit, which is usually run on a GPU and adds a quantization setup that this model size does not need.

**Consequences.** The adapter is a small file and the base model stays untouched, so a run can be thrown away cheaply. The adapter has to be merged into the base model before Ollama can use it (see 0004). LoRA may fit slightly worse than full fine-tuning; that was not measured. The real training time on a CPU is not known yet, because the model could not be downloaded where the pipeline was built.
