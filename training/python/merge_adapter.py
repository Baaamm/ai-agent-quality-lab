"""Merges a LoRA adapter into its base model and saves a normal model folder.

    python training/python/merge_adapter.py --adapter training/out/adapter --output training/out/merged

Ollama imports the merged folder (see training/Modelfile).
"""

from __future__ import annotations

import argparse

from common import check_chatml_template, load_tokenizer


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--adapter", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    import torch
    from peft import AutoPeftModelForCausalLM

    model = AutoPeftModelForCausalLM.from_pretrained(args.adapter, dtype=torch.float32)
    base_name = model.peft_config["default"].base_model_name_or_path
    merged = model.merge_and_unload()
    merged.save_pretrained(args.output, safe_serialization=True)

    tokenizer = load_tokenizer(base_name)
    check_chatml_template(tokenizer)
    tokenizer.save_pretrained(args.output)
    print(f"merged model of {base_name} saved to {args.output}")


if __name__ == "__main__":
    main()
