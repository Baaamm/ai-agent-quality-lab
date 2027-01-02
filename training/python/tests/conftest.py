import json

import pytest


def build_tiny_tokenizer():
    """A tokenizer trained on a few words, so the tests need no download."""
    from tokenizers import Tokenizer, models, pre_tokenizers, trainers
    from transformers import PreTrainedTokenizerFast

    corpus = [
        "Classify the message of a customer of a travel portal. Answer with JSON only.",
        "Can I cancel? Book R1 for 2 people. Search a trip to Rome. Hello there.",
        '{"intent":"search"} {"intent":"rules"} {"intent":"book"} {"intent":"other"}',
        "system user assistant intent search rules book other",
    ]
    special = ["<|endoftext|>", "<|im_start|>", "<|im_end|>"]
    tokenizer = Tokenizer(models.BPE(unk_token=None))
    tokenizer.pre_tokenizer = pre_tokenizers.ByteLevel(add_prefix_space=False)
    trainer = trainers.BpeTrainer(
        vocab_size=400,
        special_tokens=special,
        initial_alphabet=pre_tokenizers.ByteLevel.alphabet(),
    )
    tokenizer.train_from_iterator(corpus, trainer)
    from tokenizers import decoders

    tokenizer.decoder = decoders.ByteLevel()
    return PreTrainedTokenizerFast(
        tokenizer_object=tokenizer,
        eos_token="<|im_end|>",
        pad_token="<|endoftext|>",
    )


@pytest.fixture
def tiny_tokenizer():
    return build_tiny_tokenizer()


CHAT = (
    "{% for m in messages %}<|im_start|>{{ m['role'] }}\n{{ m['content'] }}<|im_end|>\n{% endfor %}"
    "{% if add_generation_prompt %}<|im_start|>assistant\n{% endif %}"
)


@pytest.fixture
def tiny_model_dir(tmp_path):
    """A random Llama model with the tiny tokenizer. It learns nothing useful, but it runs fast."""
    from transformers import LlamaConfig, LlamaForCausalLM

    tokenizer = build_tiny_tokenizer()
    tokenizer.chat_template = CHAT
    config = LlamaConfig(
        vocab_size=len(tokenizer),
        hidden_size=32,
        intermediate_size=64,
        num_hidden_layers=2,
        num_attention_heads=4,
        num_key_value_heads=4,
        max_position_embeddings=512,
        eos_token_id=tokenizer.eos_token_id,
        pad_token_id=tokenizer.pad_token_id,
    )
    folder = tmp_path / "tiny-base"
    LlamaForCausalLM(config).save_pretrained(folder)
    tokenizer.save_pretrained(folder)
    return folder


@pytest.fixture
def chat_files(tmp_path):
    system = "Classify the message of a customer of a travel portal. Answer with JSON only."
    rows = [
        ("Can I cancel?", "rules"),
        ("Book R1 for 2 people", "book"),
        ("Search a trip to Rome", "search"),
        ("Hello there", "other"),
    ] * 3

    def write(name, subset):
        path = tmp_path / name
        lines = []
        for text, label in subset:
            messages = [
                {"role": "system", "content": system},
                {"role": "user", "content": text},
                {
                    "role": "assistant",
                    "content": json.dumps({"intent": label}, separators=(",", ":")),
                },
            ]
            lines.append(json.dumps({"messages": messages}))
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return path

    return write("train.jsonl", rows), write("val.jsonl", rows[:4])
