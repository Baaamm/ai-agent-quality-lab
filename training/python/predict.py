"""Asks a model for the intent of every message in a chat file and measures the accuracy.

    python training/python/predict.py --model training/out/merged \
        --data training/out/test.jsonl --output training/out/python-predictions.json
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from common import (
    check_chatml_template,
    load_tokenizer,
    parse_intent,
    read_jsonl,
    render_prompt,
    user_text,
)

MAX_NEW_TOKENS = 24


def predict_intent(model, tokenizer, messages: list[dict[str, str]]) -> str:
    """Greedy answer to the system and user message. "error" when the answer is not valid."""
    import torch

    prompt = render_prompt(tokenizer, messages[:2])
    inputs = tokenizer(prompt, add_special_tokens=False, return_tensors="pt").to(model.device)
    with torch.no_grad():
        output = model.generate(
            **inputs,
            max_new_tokens=MAX_NEW_TOKENS,
            do_sample=False,
            pad_token_id=tokenizer.pad_token_id,
        )
    answer = tokenizer.decode(output[0][inputs["input_ids"].shape[1] :], skip_special_tokens=True)
    return parse_intent(answer) or "error"


def predict_file(model, tokenizer, path: str | Path) -> tuple[dict[str, str], float]:
    """Returns the prediction per message and the share that matches the label in the file."""
    model.eval()
    predictions: dict[str, str] = {}
    correct = 0
    rows = read_jsonl(path)
    for row in rows:
        messages = row["messages"]
        predicted = predict_intent(model, tokenizer, messages)
        predictions[user_text(messages)] = predicted
        expected = parse_intent(messages[-1]["content"])
        correct += int(predicted == expected)
    return predictions, correct / max(1, len(rows))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--model", required=True, help="folder of a merged model")
    parser.add_argument("--data", required=True, help="chat file (jsonl)")
    parser.add_argument("--output", required=True, help="where to write the predictions")
    args = parser.parse_args()

    from transformers import AutoModelForCausalLM

    tokenizer = load_tokenizer(args.model)
    check_chatml_template(tokenizer)
    model = AutoModelForCausalLM.from_pretrained(args.model)
    predictions, accuracy = predict_file(model, tokenizer, args.data)
    Path(args.output).parent.mkdir(parents=True, exist_ok=True)
    Path(args.output).write_text(json.dumps(predictions, indent=2) + "\n", encoding="utf-8")
    print(f"accuracy in Python: {accuracy:.3f} on {len(predictions)} messages")


if __name__ == "__main__":
    main()
