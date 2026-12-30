# Pipeline of the small intent model. Run from anywhere: make -C training <target>
# Needs: Node 22 + pnpm (repo), Python 3.10+, Docker, Ollama.
ROOT        := $(abspath $(CURDIR)/..)
PYTHON      ?= $(CURDIR)/.venv/bin/python
BASE_HF     ?= HuggingFaceTB/SmolLM2-360M-Instruct
BASE_OLLAMA ?= smollm2:360m
TUNED       ?= travelbot-intent
# Optional: an Ollama model that votes on the labels next to the keyword rules.
LABEL_MODEL ?=
# How to call Ollama, for example "docker exec ollama ollama" when it runs in a container.
OLLAMA      ?= ollama
# Options of the search, for example "--trials 10 --max-hours 4".
TUNE_FLAGS  ?=
# Set NO_MLFLOW=1 to train without the MLflow server.
NO_MLFLOW   ?=

TRAIN_FLAGS := $(if $(NO_MLFLOW),--no-mlflow)
EVAL_FLAGS  := $(if $(NO_MLFLOW),,--log-mlflow)

.PHONY: help setup up down label review-import review-export data train tune merge predict ollama eval \
        test pipeline pipeline-review resume

help: ## Show the targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | sed 's/:.*## /\t/'

setup: ## Create the Python environment in training/.venv
	python3 -m venv $(CURDIR)/.venv
	$(PYTHON) -m pip install -r $(CURDIR)/python/requirements.txt

up: ## Start Label Studio and MLflow
	docker compose -f $(CURDIR)/docker-compose.yml up -d

down: ## Stop Label Studio and MLflow (the data stays in Docker volumes)
	docker compose -f $(CURDIR)/docker-compose.yml down

label: ## Questions -> label proposals (training/out/proposals.json)
	cd $(ROOT) && pnpm training label $(if $(LABEL_MODEL),--model $(LABEL_MODEL))

review-import: ## Send the proposals that need a look to Label Studio
	cd $(ROOT) && pnpm training review-import

review-export: ## Fetch your decisions from Label Studio
	cd $(ROOT) && pnpm training review-export

data: ## Build train.jsonl, val.jsonl, test.jsonl. Unreviewed proposals are taken as they are
	cd $(ROOT) && pnpm training data --accept-unreviewed

train: ## Train the LoRA adapter
	cd $(ROOT) && $(PYTHON) training/python/train.py --train training/out/train.jsonl \
		--validation training/out/val.jsonl --base-model $(BASE_HF) $(TRAIN_FLAGS)

tune: ## Search good LoRA settings with Optuna (20 training runs unless TUNE_FLAGS says otherwise)
	cd $(ROOT) && $(PYTHON) training/python/tune.py $(TUNE_FLAGS)

merge: ## Merge the adapter into the base model
	cd $(ROOT) && $(PYTHON) training/python/merge_adapter.py --adapter training/out/adapter \
		--output training/out/merged

predict: ## Answers of the merged model in Python on the test set
	cd $(ROOT) && $(PYTHON) training/python/predict.py --model training/out/merged \
		--data training/out/test.jsonl --output training/out/python-predictions.json

ollama: ## Import the merged model into Ollama
	cd $(CURDIR) && $(OLLAMA) create $(TUNED) -f Modelfile

eval: ## Compare rules, base model, few-shot and the tuned model. Fails when the tuned one is not good enough
	cd $(ROOT) && pnpm training eval --base-model $(BASE_OLLAMA) --tuned-model $(TUNED) $(EVAL_FLAGS)

test: ## Unit tests of the Python part (no download, uses a tiny random model)
	cd $(CURDIR)/python && $(PYTHON) -m pytest -q

pipeline: label data train merge predict ollama eval ## Everything without a human review

pipeline-review: label review-import ## First half with review: stops so that you can review in Label Studio
	@echo "Now review in Label Studio (http://127.0.0.1:8080), then run: make -C training resume"

resume: review-export data train merge predict ollama eval ## Second half after the review
