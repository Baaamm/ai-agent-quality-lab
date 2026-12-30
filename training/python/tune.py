"""Searches good LoRA settings with Optuna.

    make -C training tune

Every trial is one complete training run of train.py. The test set is never used here.
"""

from __future__ import annotations

import re
import subprocess
import sys

import optuna

TRIALS = 20
EXPERIMENT = "travelbot-intent-tuning"


def suggest_params(trial: optuna.Trial) -> dict[str, float | int]:
    """The search space: which values Optuna is allowed to try."""
    return {
        "learning_rate": trial.suggest_float("learning_rate", 5e-5, 5e-4, log=True),
        "lora_r": trial.suggest_categorical("lora_r", [4, 8, 16, 32]),
        "lora_dropout": trial.suggest_float("lora_dropout", 0.0, 0.1),
        "epochs": trial.suggest_int("epochs", 2, 5),
    }


def to_flags(params: dict[str, float | int]) -> list[str]:
    """The options of train.py for one set of parameters."""
    flags = {
        "--learning-rate": params["learning_rate"],
        "--lora-r": params["lora_r"],
        "--lora-alpha": 2 * params["lora_r"],
        "--lora-dropout": params["lora_dropout"],
        "--epochs": params["epochs"],
    }
    return [part for name, value in flags.items() for part in (name, str(value))]


def train(trial_number: int, params: dict[str, float | int]) -> str:
    """Runs one training with train.py and returns what it printed."""
    folder = f"training/out/trials/{trial_number}"
    command = [
        sys.executable, "training/python/train.py",
        "--train", "training/out/train.jsonl",
        "--validation", "training/out/val.jsonl",
        "--output", f"{folder}/adapter",
        "--run-info", f"{folder}/run.json",
        "--experiment", EXPERIMENT,
        *to_flags(params),
    ]
    result = subprocess.run(command, stdout=subprocess.PIPE, text=True, check=True)
    return result.stdout


def read_accuracy(output: str) -> float:
    match = re.search(r"validation accuracy: ([0-9.]+)", output)
    if match is None:
        raise ValueError("train.py printed no validation accuracy")
    return float(match.group(1))


def objective(trial: optuna.Trial) -> float:
    return read_accuracy(train(trial.number, suggest_params(trial)))


def main() -> None:
    study = optuna.create_study(direction="maximize")
    study.optimize(objective, n_trials=TRIALS)
    flags = " ".join(to_flags(study.best_params))
    print(f"best validation accuracy: {study.best_value:.3f}")
    print(f'train again with: make -C training train TRAIN_FLAGS="{flags}"')


if __name__ == "__main__":
    main()
