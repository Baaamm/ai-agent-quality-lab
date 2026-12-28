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
   |  make train          LoRA training, runs and settings go to MLflow
   |  make merge          adapter + base model = one model folder
   |  make predict        answers of that model in Python (needed for the export check)
   |  make ollama         import the folder into Ollama
   |  make eval           rules vs base vs few-shot vs tuned, then the gate
```

`make -C training pipeline` runs everything without the review. `make -C training pipeline-review` stops after the
review import, `make -C training resume` continues after you are done.

## Architecture and workflow

**Architecture:** what talks to what. Everything runs on your machine. TypeScript prepares data and decides,
Python trains, Label Studio and MLflow run in Docker, Ollama serves the model.

```mermaid
flowchart TB
  subgraph inputs["Inputs"]
    Q["questions.json<br/>invented messages + seed label"]
    C["data/travelbot/cases.json<br/>travel bot test cases"]
    S["understand.ts<br/>system prompt"]
  end
  subgraph ts["TypeScript: src/training"]
    L["label<br/>rules, model and seed vote"]
    D["data<br/>leak check, split"]
    E["eval<br/>4 contenders + gate"]
  end
  LS[("Label Studio<br/>review")]
  subgraph py["Python: training/python"]
    T["train<br/>LoRA adapter"]
    M["merge<br/>adapter + base model"]
    P["predict<br/>answers in Python"]
  end
  ML[("MLflow<br/>runs and metrics")]
  O["Ollama<br/>travelbot-intent"]
  B["Travel bot<br/>TRAVELBOT_PROVIDER=ollama"]
  Q --> L
  L -->|unclear| LS
  LS -->|your decision| D
  L -->|agreed| D
  C -->|test set| D
  S -->|same prompt| D
  D -->|train, val| T
  T --> M
  M --> P
  M --> O
  T --> ML
  P --> E
  O --> E
  C --> E
  E --> ML
  E -->|gate passed| B
```

**Workflow:** the order of the steps and who does what. The only manual part is the review.

```mermaid
sequenceDiagram
  actor You
  participant CLI as pnpm training
  participant LS as Label Studio
  participant PY as Python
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
  You->>PY: make train
  PY->>ML: settings, loss, adapter
  You->>PY: make merge and make predict
  You->>OL: make ollama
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
| MLflow server in Docker, metric logging | **live only** |
| Training the real model (`SmolLM2-360M-Instruct`), its chat template, time on a CPU | **not run**: the model could not be downloaded where this was built. `check_chatml_template` stops the run if the template is not ChatML |
| Import of the merged folder into Ollama (`Modelfile`) | **not run** |
| Quality of the tuned model | **not measured** |

No number in this folder is a result. Run the chain and look at `training/out/eval-report.json`.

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
make -C training ollama
```

Runs `ollama create travelbot-intent -f Modelfile`. The `Modelfile` sets the ChatML template the model was trained with.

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

## Decisions

- **Answer format.** The model answers `{"intent":"rules"}`, the same JSON the bot already requests from Ollama
  with a schema. Training on a bare word would not match the constrained answer.
- **Same prompt everywhere.** The system prompt comes from `src/travelbot/understand.ts` and is copied into every
  training line, so training and use cannot drift apart.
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
