# 0004: Ollama serves the merged model

**Status:** accepted

**Context.** The travel bot already talks to Ollama over HTTP and asks for a JSON answer through a schema. A second serving stack would mean a new client and a new thing to run.

**Decision.** The adapter is merged into the base model, converted into one GGUF file with the llama.cpp converter (Ollama on Linux cannot import the merged folder directly) and imported into Ollama with a `Modelfile` (ChatML template, stop token `<|im_end|>`, temperature 0) under the name `travelbot-intent`. Training answers use the same JSON shape the bot requests, and the system prompt is copied from the bot into every training line, so training and use cannot drift apart.

**Consequences.** No change to the bot code is needed beyond choosing the model. The template in the `Modelfile` must match the one used in training; `check_chatml_template` stops the training if the base model does not use ChatML, and the agreement check in 0003 compares Python and Ollama answers. There is no hot swapping of adapters and no scaling beyond one local process, which is enough for an experiment. The conversion and the import were run end to end on GitHub on 2026-12-30.
