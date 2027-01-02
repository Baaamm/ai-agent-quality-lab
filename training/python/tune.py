"""Searches good LoRA settings with Optuna.

    make -C training tune
    make -C training tune TUNE_FLAGS="--trials 10 --max-hours 4"

Every trial is one complete training run of train.py. The test set is never used here.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

import optuna

TRIALS = 20
# The first trials are random. After them Optuna picks settings from what it has seen.
RANDOM_TRIALS = 4
BEST_FLAGS_FILE = Path("training/out/best-flags.txt")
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
        sys.executable,
        "training/python/train.py",
        "--train",
        "training/out/train.jsonl",
        "--validation",
        "training/out/val.jsonl",
        "--output",
        f"{folder}/adapter",
        "--run-info",
        f"{folder}/run.json",
        "--experiment",
        EXPERIMENT,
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


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Search good LoRA settings with Optuna.")
    parser.add_argument("--trials", type=int, default=TRIALS, help="most training runs to do")
    parser.add_argument("--max-hours", type=float, help="start no new training run after this time")
    return parser.parse_args(argv)


def search(trials: int, max_hours: float | None) -> optuna.Study:
    sampler = optuna.samplers.TPESampler(n_startup_trials=RANDOM_TRIALS)
    study = optuna.create_study(direction="maximize", sampler=sampler)
    timeout_seconds = None if max_hours is None else max_hours * 3600
    study.optimize(objective, n_trials=trials, timeout=timeout_seconds)
    return study


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    study = search(args.trials, args.max_hours)
    flags = " ".join(to_flags(study.best_params))
    BEST_FLAGS_FILE.parent.mkdir(parents=True, exist_ok=True)
    BEST_FLAGS_FILE.write_text(flags + "\n", encoding="utf-8")
    print(f"best validation accuracy: {study.best_value:.3f}")
    print(f'train again with: make -C training train TRAIN_FLAGS="{flags}"')


if __name__ == "__main__":
    main()
