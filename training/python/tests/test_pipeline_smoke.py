"""Runs train, merge and predict on a tiny random model. It checks the plumbing, not the quality."""

import json
import subprocess
import sys
from pathlib import Path

import train
from common import LABELS

HERE = Path(__file__).resolve().parent.parent


def test_train_merge_and_predict(tiny_model_dir, chat_files, tmp_path):
    train_file, validation_file = chat_files
    adapter = tmp_path / "adapter"
    run_info = tmp_path / "run.json"

    train.main(
        [
            "--train",
            str(train_file),
            "--validation",
            str(validation_file),
            "--base-model",
            str(tiny_model_dir),
            "--output",
            str(adapter),
            "--run-info",
            str(run_info),
            "--epochs",
            "1",
            "--batch-size",
            "4",
            "--no-mlflow",
        ]
    )
    assert (adapter / "adapter_model.safetensors").exists()
    assert json.loads(run_info.read_text())["adapter"] == str(adapter)

    merged = tmp_path / "merged"
    subprocess.run(
        [
            sys.executable,
            str(HERE / "merge_adapter.py"),
            "--adapter",
            str(adapter),
            "--output",
            str(merged),
        ],
        check=True,
        cwd=HERE,
    )
    assert (merged / "model.safetensors").exists()
    assert (merged / "tokenizer_config.json").exists()

    predictions_file = tmp_path / "predictions.json"
    subprocess.run(
        [
            sys.executable,
            str(HERE / "predict.py"),
            "--model",
            str(merged),
            "--data",
            str(validation_file),
            "--output",
            str(predictions_file),
        ],
        check=True,
        cwd=HERE,
    )
    predictions = json.loads(predictions_file.read_text())
    assert set(predictions) == {
        "Can I cancel?",
        "Book R1 for 2 people",
        "Search a trip to Rome",
        "Hello there",
    }
    assert all(value in (*LABELS, "error") for value in predictions.values())
