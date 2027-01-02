"""DeepEval sidecar: scores RAG answers with DeepEval (Apache-2.0) over a small HTTP API.

DeepEval is a Python library, so the TypeScript simulation calls this service instead of
importing it. The judge model is any OpenAI-compatible endpoint (Ollama or LiteLLM).
"""

from __future__ import annotations

import json
import os
import re
from typing import Any

import httpx
from deepeval.metrics import (
    AnswerRelevancyMetric,
    ContextualPrecisionMetric,
    ContextualRecallMetric,
    FaithfulnessMetric,
    GEval,
)
from deepeval.models import DeepEvalBaseLLM
from deepeval.test_case import LLMTestCase, SingleTurnParams
from fastapi import FastAPI
from pydantic import BaseModel

BASE_URL = os.environ.get("LLM_BASE_URL", "http://localhost:11434/v1").rstrip("/")
API_KEY = os.environ.get("LLM_API_KEY") or None
JUDGE_MODEL = os.environ.get("JUDGE_MODEL", "qwen2.5:7b-instruct")
TIMEOUT = float(os.environ.get("JUDGE_TIMEOUT_SECONDS", "600"))


def extract_json(text: str) -> Any:
    """Small models often wrap JSON in prose or code fences; take the outermost object."""
    match = re.search(r"\{[\s\S]*\}", text)
    if not match:
        raise ValueError(f"judge returned no JSON: {text[:120]!r}")
    return json.loads(match.group(0))


class OpenAICompatibleJudge(DeepEvalBaseLLM):
    def __init__(self, base_url: str, model: str, api_key: str | None) -> None:
        self._base_url = base_url
        self._model = model
        self._headers = {"authorization": f"Bearer {api_key}"} if api_key else {}
        super().__init__(model)

    def load_model(self) -> OpenAICompatibleJudge:
        return self

    def _body(self, prompt: str, schema: type[BaseModel] | None) -> dict[str, Any]:
        body: dict[str, Any] = {
            "model": self._model,
            "temperature": 0,
            "messages": [{"role": "user", "content": prompt}],
        }
        if schema is not None:
            body["response_format"] = {"type": "json_object"}
        return body

    @staticmethod
    def _answer_of(response: httpx.Response, schema: type[BaseModel] | None) -> Any:
        """The model's text, or the parsed object if DeepEval asked for a schema."""
        response.raise_for_status()
        text = response.json()["choices"][0]["message"]["content"]
        return text if schema is None else schema.model_validate(extract_json(text))

    def generate(self, prompt: str, schema: type[BaseModel] | None = None) -> Any:
        response = httpx.post(
            f"{self._base_url}/chat/completions",
            json=self._body(prompt, schema),
            headers=self._headers,
            timeout=TIMEOUT,
        )
        return self._answer_of(response, schema)

    async def a_generate(self, prompt: str, schema: type[BaseModel] | None = None) -> Any:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            response = await client.post(
                f"{self._base_url}/chat/completions",
                json=self._body(prompt, schema),
                headers=self._headers,
            )
        return self._answer_of(response, schema)

    def get_model_name(self) -> str:
        return self._model


class Case(BaseModel):
    id: str
    question: str
    answer: str
    contexts: list[str]
    expectedAnswer: str


class EvaluateRequest(BaseModel):
    cases: list[Case]


app = FastAPI(title="deepeval-sidecar")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "judge": JUDGE_MODEL}


def metrics_for(case: Case, judge: DeepEvalBaseLLM) -> dict[str, Any]:
    """A fresh metric object per case: DeepEval metrics keep state between measurements."""
    common = {"model": judge, "async_mode": False, "include_reason": True}
    metrics: dict[str, Any] = {"answer_relevancy": AnswerRelevancyMetric(**common)}
    if case.contexts:
        metrics["faithfulness"] = FaithfulnessMetric(**common)
        metrics["contextual_precision"] = ContextualPrecisionMetric(**common)
        metrics["contextual_recall"] = ContextualRecallMetric(**common)
    metrics["correctness"] = GEval(
        name="Correctness",
        criteria="Does the actual output state the same facts as the expected output, without contradicting it?",
        evaluation_params=[SingleTurnParams.ACTUAL_OUTPUT, SingleTurnParams.EXPECTED_OUTPUT],
        model=judge,
        async_mode=False,
    )
    return metrics


@app.post("/evaluate")
def evaluate(payload: EvaluateRequest) -> dict[str, Any]:
    judge = OpenAICompatibleJudge(BASE_URL, JUDGE_MODEL, API_KEY)
    results = []
    for case in payload.cases:
        test_case = LLMTestCase(
            input=case.question,
            actual_output=case.answer,
            expected_output=case.expectedAnswer,
            retrieval_context=case.contexts,
        )
        scores: dict[str, float | None] = {}
        reasons: dict[str, str] = {}
        for name, metric in metrics_for(case, judge).items():
            try:
                metric.measure(test_case)
                scores[name] = float(metric.score) if metric.score is not None else None
                if getattr(metric, "reason", None):
                    reasons[name] = str(metric.reason)
            except Exception as error:  # noqa: BLE001 - one failing metric must not abort the whole run
                scores[name] = None
                reasons[name] = f"error: {error}"[:300]
        results.append({"id": case.id, "scores": scores, "reasons": reasons})
    return {"results": results}
