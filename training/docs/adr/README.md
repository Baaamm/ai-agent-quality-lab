# Architecture decision records: training

Short notes on why the training chain looks the way it does. Each record states the context, the decision and what it costs. The platform decisions are in [`deploy/docs/adr`](../../../deploy/docs/adr/README.md).

| No. | Decision |
| --- | --- |
| [0001](0001-lora-instead-of-full-fine-tuning-or-qlora.md) | LoRA instead of full fine-tuning or QLoRA |
| [0002](0002-label-voting-with-human-review.md) | Label voting with a human review in Label Studio |
| [0003](0003-gate-against-four-contenders.md) | A gate against four contenders |
| [0004](0004-ollama-for-serving-the-merged-model.md) | Ollama serves the merged model |
| [0005](0005-default-training-settings-and-optional-search.md) | Default training settings, parameter search as an optional step |
