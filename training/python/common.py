"""Helpers shared by training, merging and prediction. Nothing here needs a GPU."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

LABELS = ("search", "rules", "book", "other")
IGNORE_INDEX = -100

# What the Modelfile asks Ollama to build. The training must see exactly this layout.
CHATML_EXAMPLE = (
    "<|im_start|>system\nS<|im_end|>\n"
    "<|im_start|>user\nU<|im_end|>\n"
    "<|im_start|>assistant\n"
)


def read_jsonl(path: str | Path) -> list[dict[str, Any]]:
    lines = Path(path).read_text(encoding="utf-8").splitlines()
    return [json.loads(line) for line in lines if line.strip()]


def user_text(messages: list[dict[str, str]]) -> str:
    return next(message["content"] for message in messages if message["role"] == "user")


def parse_intent(answer: str) -> str | None:
    """Reads the first {"intent": "..."} object of a model answer. Returns None for anything else."""
    start = answer.find("{")
    if start == -1:
        return None
    try:
        parsed, _ = json.JSONDecoder().raw_decode(answer[start:])
    except ValueError:
        return None
    intent = parsed.get("intent") if isinstance(parsed, dict) else None
    return intent if intent in LABELS else None


def load_tokenizer(name_or_path: str):
    from transformers import AutoTokenizer

    tokenizer = AutoTokenizer.from_pretrained(name_or_path)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    return tokenizer


def check_chatml_template(tokenizer) -> None:
    """Stops early when the model does not use ChatML, because training/Modelfile assumes it."""
    messages = [{"role": "system", "content": "S"}, {"role": "user", "content": "U"}]
    rendered = tokenizer.apply_chat_template(
        messages, tokenize=False, add_generation_prompt=True
    )
    if rendered != CHATML_EXAMPLE:
        raise ValueError(
            "This model does not use the ChatML chat template. Adapt TEMPLATE in "
            f"training/Modelfile and CHATML_EXAMPLE in common.py.\nGot: {rendered!r}"
        )


def render_prompt(tokenizer, messages: list[dict[str, str]]) -> str:
    """System and user message plus the start of the answer."""
    return tokenizer.apply_chat_template(
        messages, tokenize=False, add_generation_prompt=True
    )


def render_answer(tokenizer, messages: list[dict[str, str]]) -> str:
    """The part after the prompt that the model has to learn, ending with the stop token."""
    prompt = render_prompt(tokenizer, messages[:-1])
    full = tokenizer.apply_chat_template(messages, tokenize=False)
    if not full.startswith(prompt):
        raise ValueError("The chat template does not extend the prompt, masking would be wrong")
    return full[len(prompt) :].rstrip("\n")


def encode_example(tokenizer, messages: list[dict[str, str]], max_length: int) -> dict:
    """Token ids for one example. Only the answer counts for the loss, the prompt is masked."""
    prompt_ids = tokenizer(
        render_prompt(tokenizer, messages[:-1]), add_special_tokens=False
    )["input_ids"]
    answer_ids = tokenizer(
        render_answer(tokenizer, messages), add_special_tokens=False
    )["input_ids"]
    if len(prompt_ids) + len(answer_ids) > max_length:
        raise ValueError(
            f"Example has {len(prompt_ids) + len(answer_ids)} tokens, max_length is {max_length}"
        )
    return {
        "input_ids": prompt_ids + answer_ids,
        "labels": [IGNORE_INDEX] * len(prompt_ids) + answer_ids,
    }


def collate(batch: list[dict], pad_token_id: int) -> dict:
    """Pads every example on the right to the longest one of the batch."""
    import torch

    longest = max(len(item["input_ids"]) for item in batch)

    def padded(key: str, fill: int) -> list[list[int]]:
        return [item[key] + [fill] * (longest - len(item[key])) for item in batch]

    attention = [[1] * len(item["input_ids"]) for item in batch]
    attention = [row + [0] * (longest - len(row)) for row in attention]
    return {
        "input_ids": torch.tensor(padded("input_ids", pad_token_id)),
        "attention_mask": torch.tensor(attention),
        "labels": torch.tensor(padded("labels", IGNORE_INDEX)),
    }
