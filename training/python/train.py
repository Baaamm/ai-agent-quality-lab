"""Trains a LoRA adapter that answers {"intent": "..."} for a customer message.

    python training/python/train.py --train training/out/train.jsonl \
        --validation training/out/val.jsonl

Only the answer counts for the loss. The base model stays unchanged, only the small adapter is trained.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from common import (
    check_chatml_template,
    collate,
    encode_example,
    load_tokenizer,
    read_jsonl,
)
from tracking import RunTracker, file_sha256

DEFAULT_BASE_MODEL = "HuggingFaceTB/SmolLM2-360M-Instruct"
LORA_TARGET_MODULES = ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--train", required=True)
    parser.add_argument("--validation", required=True)
    parser.add_argument("--base-model", default=DEFAULT_BASE_MODEL)
    parser.add_argument("--output", default="training/out/adapter")
    parser.add_argument("--run-info", default="training/out/run.json")
    parser.add_argument("--epochs", type=float, default=3)
    parser.add_argument("--learning-rate", type=float, default=2e-4)
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--lora-r", type=int, default=16)
    parser.add_argument("--lora-alpha", type=int, default=32)
    parser.add_argument("--lora-dropout", type=float, default=0.05)
    parser.add_argument("--max-length", type=int, default=512)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--experiment", default="travelbot-intent")
    parser.add_argument("--mlflow-uri", default="http://127.0.0.1:5000")
    parser.add_argument("--no-mlflow", action="store_true")
    return parser.parse_args(argv)


def encode_file(tokenizer, path: str, max_length: int) -> list[dict]:
    return [encode_example(tokenizer, row["messages"], max_length) for row in read_jsonl(path)]


def add_lora(model, args: argparse.Namespace):
    from peft import LoraConfig, get_peft_model

    config = LoraConfig(
        r=args.lora_r,
        lora_alpha=args.lora_alpha,
        lora_dropout=args.lora_dropout,
        target_modules=LORA_TARGET_MODULES,
        task_type="CAUSAL_LM",
    )
    return get_peft_model(model, config)


def make_log_callback(tracker: RunTracker):
    from transformers import TrainerCallback

    class LogToTracker(TrainerCallback):
        def on_log(self, args, state, control, logs=None, **kwargs):
            numbers = {k: v for k, v in (logs or {}).items() if isinstance(v, (int, float))}
            tracker.log_metrics(numbers, step=state.global_step)

    return LogToTracker()


def build_trainer(model, tokenizer, train_data, validation_data, args, tracker):
    from transformers import Trainer, TrainingArguments

    training_args = TrainingArguments(
        output_dir=str(Path(args.output).parent / "trainer-work"),
        num_train_epochs=args.epochs,
        learning_rate=args.learning_rate,
        per_device_train_batch_size=args.batch_size,
        per_device_eval_batch_size=args.batch_size,
        lr_scheduler_type="cosine",
        warmup_steps=5,
        logging_steps=5,
        eval_strategy="epoch",
        save_strategy="no",
        report_to="none",
        seed=args.seed,
        data_seed=args.seed,
        remove_unused_columns=False,
        disable_tqdm=True,
    )
    return Trainer(
        model=model,
        args=training_args,
        train_dataset=train_data,
        eval_dataset=validation_data,
        data_collator=lambda batch: collate(batch, tokenizer.pad_token_id),
        callbacks=[make_log_callback(tracker)],
    )


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)

    import torch
    from transformers import AutoModelForCausalLM, set_seed

    set_seed(args.seed)
    tokenizer = load_tokenizer(args.base_model)
    check_chatml_template(tokenizer)
    train_data = encode_file(tokenizer, args.train, args.max_length)
    validation_data = encode_file(tokenizer, args.validation, args.max_length)

    model = add_lora(
        AutoModelForCausalLM.from_pretrained(args.base_model, dtype=torch.float32), args
    )
    model.print_trainable_parameters()

    with RunTracker(not args.no_mlflow, args.mlflow_uri, args.experiment) as tracker:
        tracker.log_params(
            {
                "base_model": args.base_model,
                "lora_r": args.lora_r,
                "lora_alpha": args.lora_alpha,
                "lora_dropout": args.lora_dropout,
                "learning_rate": args.learning_rate,
                "epochs": args.epochs,
                "batch_size": args.batch_size,
                "seed": args.seed,
                "train_examples": len(train_data),
                "validation_examples": len(validation_data),
                "train_sha256": file_sha256(args.train),
                "validation_sha256": file_sha256(args.validation),
            }
        )
        trainer = build_trainer(model, tokenizer, train_data, validation_data, args, tracker)
        trainer.train()

        from predict import predict_file

        _, validation_accuracy = predict_file(model, tokenizer, args.validation)
        tracker.log_metrics({"validation_accuracy": validation_accuracy})
        print(f"validation accuracy: {validation_accuracy:.3f}")

        model.save_pretrained(args.output)
        tracker.log_folder(args.output, "adapter")
        run_info = {
            "runId": tracker.run_id,
            "adapter": args.output,
            "baseModel": args.base_model,
            "seed": args.seed,
            "trainSha256": file_sha256(args.train),
        }
        Path(args.run_info).parent.mkdir(parents=True, exist_ok=True)
        Path(args.run_info).write_text(json.dumps(run_info, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
