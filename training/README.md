# Training a small intent model with LoRA

The travel bot asks a model one question: which **intent** does this message have (`search`, `rules`,
`book`, `other`)? This folder trains a small local model for exactly that, with a human check on the labels,
and tests whether it is better than the alternatives before anybody uses it.

It is an experiment, not a recommendation. A prompt or a few examples may already be enough, so the last step
**compares the tuned model with the keyword rules, with the untouched base model and with the base model plus a
few examples in the prompt**. If the tuned model does not win, the gate fails and nothing changes.

## The chain

```
questions.json            invented customer messages with a label
   |  make label          keyword rules (and optionally a model) vote on every label
   |                      all voters agree -> accepted, otherwise -> needs a look
   |  make review-import  only the unclear ones go to Label Studio, pre-filled
   |  (you review)        confirm or change, in the browser
   |  make review-export
   |  make data           train / validation / test files, duplicates and test copies removed
   |  make tune           optional: search good settings, then train with them
   |  make train          LoRA training, runs and settings go to MLflow
   |  make merge          adapter + base model = one model folder
   |  make predict        answers of that model in Python (needed for the export check)
   |  make gguf           model folder -> one GGUF file
   |  make ollama         import that file into Ollama
   |  make eval           rules vs base vs few-shot vs tuned, then the gate
```

**One command each, after the one-time setup (`make -C training setup up` and `ollama pull smollm2:360m`):**

```bash
make -C training pipeline          # everything, without the review
make -C training pipeline-review   # stops after the review import, then review in Label Studio
make -C training resume            # continues after the review
```

Without the review, unclear labels are taken as proposed. `eval` exits with an error when the gate fails, and the
bot only gets the model when the gate passes.

## Architecture and workflow

**Architecture:** the three phases and what talks to what. Dashed boxes are inputs, the bar on the right is
MLflow, which records the training runs and the evaluation results.

![Architecture of the LoRA intent model pipeline](docs/architecture.png)

**Workflow:** the order of the steps and who does what. The only manual part is the review.

```mermaid
sequenceDiagram
  actor You
  participant CLI as Pipeline
  participant LS as Label Studio
  participant PY as Training
  participant ML as MLflow
  participant OL as Ollama
  You->>CLI: make label
  CLI->>CLI: rules, model and seed label vote
  You->>CLI: make review-import
  CLI->>LS: unclear messages, pre-filled
  You->>LS: confirm or change
  You->>CLI: make review-export
  LS-->>CLI: your decisions
  You->>CLI: make data
  CLI-->>PY: train.jsonl and val.jsonl
  opt search good settings
    You->>PY: make tune
    PY->>ML: 20 trials
    PY-->>You: train command with the best settings
  end
  You->>PY: make train
  PY->>ML: settings, loss, adapter
  You->>PY: make merge and make predict
  You->>OL: make gguf and make ollama
  You->>CLI: make eval
  CLI->>OL: test messages, 4 contenders
  CLI->>CLI: gate decides
  CLI->>ML: test accuracies
```

## What was checked, and what was not

| Part | Status |
|---|---|
| Voting, review files, split, leak check, gate, Label Studio and MLflow clients (against fake servers) | **verified**: `pnpm test` (`tests/training`) |
| Training, merge and prediction code | **verified** with a tiny random model: `make -C training test`. A second run showed that it can memorize 12 examples, so the loss mask and the answer parsing work |
| Label Studio API calls (project, import, export, token) | **live only**: written against the documentation, never run against a server |
| MLflow server in Docker, metric logging | **run on GitHub** (2026-12-30) |
| Training the real model (`SmolLM2-360M-Instruct`), its chat template, time on a CPU | **run on GitHub** (2026-12-30): training took 6 to 9 minutes on a standard runner |
| GGUF conversion and import into Ollama (`Modelfile`) | **run on GitHub** (2026-12-30) |
| Quality of the tuned model | **measured** (2026-12-30): gate passed after the search, on a small and easy test set |

First results on the 29 test messages (2026-12-30, standard GitHub runner):

| Contender | Right | Accuracy | 95 % interval |
|---|---|---|---|
| `travelbot-intent` (LoRA), settings from the search | 29 | 100 % | 88.3 % to 100 % |
| Keyword rules | 24 | 82.8 % | 65.5 % to 92.4 % |
| `travelbot-intent` (LoRA), default settings | 21 | 72.4 % | 54.3 % to 85.3 % |
| `smollm2:360m`, few-shot | 19 | 65.5 % | 47.3 % to 80.1 % |
| `smollm2:360m`, zero-shot | 10 | 34.5 % | 19.9 % to 52.7 % |

With the default settings the gate failed. A search with 15 runs found settings that pass it: learning rate
0.00037, LoRA rank 16, alpha 32, dropout 0.028, 5 epochs (validation 95.8 %, 23 of 24). Five other runs reached the
same validation accuracy, so these exact values are not special.

Do not read 100 % as "the model makes no mistakes". The test messages are few, written by the same author in the
same style as the training questions, and 8 of the 29 share at least half of their words with a training or
validation message (none is identical). The test set was also looked at before the search was started. Your own run
writes `training/out/eval-report.json`.

**Not covered by this run.** The pipeline ran from the data to the gate, but two steps are still open:

- **Human review.** Label Studio was skipped, so the labels that needed a look were taken as proposed.
- **Use in the bot.** The travel bot has not used the new model for a single request.

## Before you start

You need Node 22 with pnpm (`pnpm install` in the repo root), Python 3.10 or newer, Docker and
[Ollama](https://ollama.com). A GPU is not needed for the default model (360 million parameters); a CPU run takes
longer, how long depends on your machine.

## Step by step

All commands run from the repo root.

**1. Create the Python environment.**

```bash
make -C training setup
```

Creates `training/.venv` and installs `training/python/requirements.txt` into it.

**2. Start Label Studio and MLflow.** Skip this if you train without a review and without MLflow (`NO_MLFLOW=1`).

```bash
make -C training up
```

Starts both with Docker Compose. Label Studio: http://127.0.0.1:8080 (user `admin@example.com`, password
`local-only-password`). MLflow: http://127.0.0.1:5000. The first start of MLflow installs it inside the container
and takes a minute. The values are demo defaults, see `training/docker-compose.yml`.

If Label Studio answers with 401, open **Organization → API Token Settings** in its web page, switch on
"Legacy tokens", and set `LABEL_STUDIO_TOKEN` to the token shown on your account page. A personal access token
works too with `LABEL_STUDIO_TOKEN_SCHEME=Bearer`.

**3. Pull the Ollama models.**

```bash
ollama pull smollm2:360m
```

Downloads the base model that the comparison uses. Training itself downloads `HuggingFaceTB/SmolLM2-360M-Instruct`
from Hugging Face on the first run.

**4. Create label proposals.**

```bash
make -C training label
```

Reads `training/data/questions.json`, asks the keyword rules of the bot for their opinion and compares it with the
label written next to each question. Result: `training/out/proposals.json`. Agreement means accepted, anything
else is marked "review". With only the rules as a second voter about 4 in 10 questions are marked, because the
rules answer "other" whenever no keyword matches. A model as a third voter makes that better:

```bash
make -C training label LABEL_MODEL=smollm2:360m
```

**5. Review the unclear ones (optional).**

```bash
make -C training review-import
```

Creates the project "Travel bot intents" in Label Studio and sends the marked questions. Each task shows the
message, who voted what, and the proposal already selected. Open the page, confirm or change the intent, submit.
Running the command again sends only questions that are not in the project yet.

```bash
make -C training review-export
```

Fetches your decisions into `training/out/reviewed.json`. Skipped tasks are ignored, the newest annotation of a task wins.

**6. Build the data files.**

```bash
make -C training data
```

Writes `train.jsonl`, `val.jsonl` and `test.jsonl` and prints a report. Your review decision beats the proposal.
Proposals nobody has looked at are taken as they are (without them the intents would be unbalanced). The data step
also drops a training message that equals or nearly equals a test message, removes duplicates and drops messages
that got two different labels. The test file is **derived from `data/travelbot/cases.json`** and never used for training.

**7. Train.**

```bash
make -C training train
```

Trains a LoRA adapter (r = 16, alpha = 32, all linear layers, 3 epochs). Only the answer counts for the loss.
Settings, loss, validation accuracy, a hash of the data files and the adapter go to MLflow; the run id is written to
`training/out/run.json`. Change a setting with `python training/python/train.py --help`, one at a time, and compare
the runs in MLflow. Without MLflow: `make -C training train NO_MLFLOW=1`.

**8. Merge the adapter into the model.**

```bash
make -C training merge
```

Writes `training/out/merged`, a normal model folder.

**9. Let Python answer the test questions.**

```bash
make -C training predict
```

Saves what the merged model answers in Python. The evaluation later compares this with the answers from
Ollama. If they differ a lot, the export or the chat template is wrong.

**10. Import the model into Ollama.**

```bash
make -C training gguf ollama
```

Ollama on Linux cannot import the merged folder directly. `gguf` therefore converts it into
`training/out/model.gguf` with the converter of [llama.cpp](https://github.com/ggml-org/llama.cpp) (a fixed release,
fetched once into `training/.llama.cpp`). `ollama` then runs `ollama create travelbot-intent -f Modelfile`. The
`Modelfile` sets the ChatML template the model was trained with.

**11. Compare and decide.**

```bash
make -C training eval
```

Runs the 29 test messages through four contenders and prints accuracy with a 95 % interval:

| Contender | What it shows |
|---|---|
| keyword rules | what you have without any model |
| base model, zero-shot | what the small model can do untouched |
| base model, few-shot | what a better prompt achieves without training |
| tuned model | whether LoRA adds anything |

The gate fails (exit code 1) if the tuned model is under 80 % (`--min-accuracy`), worse than any contender, or if
Ollama and Python agree on less than 90 % of the answers (`--min-agreement`). Failed model calls count as wrong.
Test accuracies are also written to the MLflow run of the training.

**12. Use it in the travel bot** (only after the gate passed).

```bash
TRAVELBOT_PROVIDER=ollama OLLAMA_MODEL=travelbot-intent pnpm travelbot serve
```

## Tuning the settings automatically

The model reads a customer message and names the intent, for example `search`. The large base model stays unchanged.
Training only writes a small adapter next to it (LoRA). Four settings decide how well that works:

| Setting | In plain words | Too low | Too high | Default | Searched |
|---|---|---|---|---|---|
| learning rate | how strongly the model corrects itself after a mistake | learns very slowly | jumps back and forth | 0.0002 | 0.00005 to 0.0005 |
| LoRA rank | how large the adapter is, like the size of a notepad | cannot hold enough | needs more memory, learns by heart | 16 | 4, 8, 16, 32 |
| epochs | how often the model reads all training messages | has not learned enough | only knows these sentences | 3 | 2 to 5 |
| dropout | share that is switched off at random while learning | learns by heart | learns too little | 0.05 | 0 to 0.1 |

LoRA alpha is not searched. It is always twice the rank.

[Optuna](https://optuna.org) tries combinations, trains with each one and keeps the one with the highest accuracy on
the validation set. An accuracy of 0.9 means 9 of 10 messages are recognised.

```bash
make -C training setup up label data
make -C training tune
```

- `setup` installs the Python packages, `up` starts MLflow, `label` proposes a label for each question and `data`
  builds the training files.
- `tune` runs 20 complete trainings and prints the command that trains once more with the best settings.
  `make -C training tune TUNE_FLAGS="--trials 10 --max-hours 4"` changes the number and stops starting new runs
  after 4 hours. The first 4 runs are random, the later ones use what the search has seen.

**What MLflow records.** Each trial is its own run in the experiment `travelbot-intent-tuning`, with its settings,
loss, validation accuracy and adapter. Sort the runs by `validation_accuracy` at <http://127.0.0.1:5000>. The search
itself is not stored: if it stops, it starts again from the beginning.

**Limits.** The validation set has only 24 messages, so one mistake moves the accuracy by about 4 points and small
differences between trials can be chance.
The test set is not used for tuning. Check the final model with `make -C training eval`.

## Running it on GitHub

The workflow [`train`](../.github/workflows/train.yml) does the whole chain on a GitHub runner (CPU only). Open
**Actions → train → Run workflow** and choose:

| Input | Meaning | Default |
|---|---|---|
| trials | training runs of the search, `0` trains once with the default settings | 0 |
| max_hours | the search starts no new run after this time | 4 |

- Unclear labels are taken as proposed, nobody reviews them.
- The evaluation report appears on the run page. The artifact `training-results` holds the report and the MLflow
  database with all runs, and is kept for 7 days.
- A failed gate turns the run red. That is a result, not a broken workflow.
- GitHub stops a job after 6 hours. In a private repository the run uses your included minutes.

Measured on 2026-12-30: about 11 minutes without search, 1 hour 47 minutes with 15 search runs.

## When is it worth it?

**Hardware.** Neither model here needs a GPU: training and inference ran on standard GitHub-hosted CPU runners,
and a LoRA training run without a search took 6 to 9 minutes (2026-12-30). A larger model or many parallel users
make a GPU worthwhile; that was not measured here.

| | SmolLM2 360M with LoRA | Qwen2.5 1.5B with an optimized prompt |
|---|---|---|
| End test (40) | 35 | 37 |
| Hold-out conversations (14) | 14 | 12 |
| Parameters | 360 million | 1.5 billion, so more memory and slower answers |
| Upkeep | training data, training runs, model releases | only the prompt |

The test sets are small, see [the experiment](docs/experiment-prompt-vs-lora.md). The bot runs the merged model,
not the small adapter alone.

Try the cheaper step first: rules, then a better prompt, then fine-tuning.

## Learning from production (idea, not built)

1. Langfuse collects the traces and scores them.
2. An alert on a score reports that quality dropped. Langfuse offers alerts on Cloud and on self-hosted version 4
   or later; none is configured in this repository.
3. A person reviews the failed cases and labels them, for example in Label Studio.
4. If a better prompt or rule does not fix them, the cases go into the training data.
5. The new model is used only if it passes the gate on test sets that are never trained on.

This should not run without a person: unreviewed traffic teaches the model its own mistakes, users could push
wrong examples into the training data on purpose, and real messages may contain personal data.

## Decisions

The larger ones are written up with context and costs in [`docs/adr`](docs/adr/README.md). The smaller ones:

- **Answer format.** The model answers `{"intent":"rules"}`, the same JSON the bot already requests from Ollama
  with a schema. Training on a bare word would not match the constrained answer.
- **Same prompt everywhere.** The system prompt is `ollamaInstructions` from `data/travelbot/config.json` plus the
  fixed safety sentence in `src/travelbot/prompt.ts`. It is copied into every training line, so training and use
  cannot drift apart. Change the instructions first (see [`prompt-optimizer`](../prompt-optimizer/README.md)),
  then build the data and train.
- **Plain `Trainer` and PEFT instead of TRL.** Fewer moving parts, and the trainer APIs of TRL change often.
  The loss mask is 20 lines in `python/common.py` and has tests.
- **LoRA, not full fine-tuning or QLoRA.** The model is small, memory is not the problem. QLoRA needs a GPU and adds a setup.
- **Test set from existing cases.** One source of truth. Only single-message cases that start with the
  classification are usable (follow-ups like "2 people" or "yes" say nothing about an intent): 29 of 35.

## Limits

- **29 test messages are very few.** The interval in the report shows how wide the uncertainty is. The intents are
  uneven (`rules` 11, `search` 10, `book` 6, `other` 2). A difference of a few points means nothing.
- **The training questions are invented and written by one author.** The test cases are written in a similar style, so
  the test is easier than real traffic would be. Messages with the injection phrases never reach the model in the bot
  (the rules catch them first), but they are part of the test.
- **`advise` is not trained.** Only the Groq provider answers it.
- **Label Studio only helps if you really look.** Confirming 60 proposals without reading them teaches the model the
  mistakes of the rules.
- **The Python tests are not part of CI** because they need PyTorch. Run `make -C training test`.
- **Training on real customer messages needs more**: data protection, versioned data sets (for example DVC), a model
  registry with rollback, monitoring. None of that is here.
