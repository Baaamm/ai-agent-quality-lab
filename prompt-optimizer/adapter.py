"""Tells gepa how good a rewritten classifier prompt is, by asking the model the bot uses."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass

from gepa.core.adapter import EvaluationBatch

COMPONENT = "instructions"

# (instructions, messages) -> one intent per message, None where the model failed
Classify = Callable[[str, Sequence[str]], Sequence[str | None]]


@dataclass(frozen=True)
class Question:
    text: str
    label: str


class IntentPromptAdapter:
    """One point for every message the model sorts into the right intent."""

    # gepa reads this attribute: None means that the writing model proposes the new prompts.
    propose_new_texts = None

    def __init__(self, classify: Classify, min_length: int, max_length: int) -> None:
        self._classify = classify
        self._min_length = min_length
        self._max_length = max_length

    def evaluate(self, batch, candidate, capture_traces=False) -> EvaluationBatch:
        answers = self._answers(candidate[COMPONENT], batch)
        scores = [float(answer == question.label) for question, answer in zip(batch, answers)]
        trajectories = list(zip(batch, answers)) if capture_traces else None
        return EvaluationBatch(outputs=answers, scores=scores, trajectories=trajectories)

    def make_reflective_dataset(self, candidate, eval_batch, components_to_update):
        """What the writing model gets to see: each message, the answer and the right intent."""
        examples = [
            {
                "Inputs": question.text,
                "Generated Outputs": answer or "no answer",
                "Feedback": _feedback(question, answer),
            }
            for question, answer in eval_batch.trajectories
        ]
        return {component: examples for component in components_to_update}

    def _answers(self, instructions: str, batch: Sequence[Question]) -> list[str | None]:
        # The bot would refuse instructions of this length, so the model is not asked at all.
        if not self._min_length <= len(instructions) <= self._max_length:
            return [None] * len(batch)
        return list(self._classify(instructions, [question.text for question in batch]))


def _feedback(question: Question, answer: str | None) -> str:
    if answer == question.label:
        return f"Correct, the intent is {question.label}."
    return f"Wrong. The correct intent is {question.label}."
