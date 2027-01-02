"""Records a training run in MLflow. With tracking switched off every call does nothing."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Self


def file_sha256(path: str | Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class RunTracker:
    def __init__(self, enabled: bool, tracking_uri: str, experiment: str) -> None:
        self.enabled = enabled
        self.run_id: str | None = None
        self._mlflow = None
        if enabled:
            import mlflow

            mlflow.set_tracking_uri(tracking_uri)
            mlflow.set_experiment(experiment)
            self._mlflow = mlflow

    def __enter__(self) -> Self:
        if self._mlflow:
            self.run_id = self._mlflow.start_run().info.run_id
        return self

    def __exit__(self, *exc_info) -> None:
        if self._mlflow:
            self._mlflow.end_run()

    def log_params(self, params: dict) -> None:
        if self._mlflow:
            self._mlflow.log_params(params)

    def log_metrics(self, metrics: dict[str, float], step: int | None = None) -> None:
        if self._mlflow:
            self._mlflow.log_metrics(metrics, step=step)

    def log_folder(self, folder: str | Path, artifact_path: str) -> None:
        if self._mlflow:
            self._mlflow.log_artifacts(str(folder), artifact_path=artifact_path)
