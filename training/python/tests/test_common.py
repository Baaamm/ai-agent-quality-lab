import pytest

from common import (
    CHATML_EXAMPLE,
    IGNORE_INDEX,
    check_chatml_template,
    collate,
    encode_example,
    parse_intent,
    render_answer,
    user_text,
)

CHATML_TEMPLATE = (
    "{% for m in messages %}<|im_start|>{{ m['role'] }}\n{{ m['content'] }}<|im_end|>\n{% endfor %}"
    "{% if add_generation_prompt %}<|im_start|>assistant\n{% endif %}"
)

MESSAGES = [
    {"role": "system", "content": "S"},
    {"role": "user", "content": "Can I cancel?"},
    {"role": "assistant", "content": '{"intent":"rules"}'},
]


@pytest.fixture
def tokenizer(tiny_tokenizer):
    tiny_tokenizer.chat_template = CHATML_TEMPLATE
    return tiny_tokenizer


def test_parse_intent_reads_valid_answers():
    assert parse_intent('{"intent":"book"}') == "book"
    assert parse_intent('Sure! {"intent": "rules"} Done') == "rules"
    assert parse_intent('{"intent":"book"}\n{"intent":"other"}') == "book"


@pytest.mark.parametrize("answer", ["", "book", '{"intent":"advise"}', '{"x":1}', "[1]", "{broken"])
def test_parse_intent_rejects_everything_else(answer):
    assert parse_intent(answer) is None


def test_user_text_finds_the_user_message():
    assert user_text(MESSAGES) == "Can I cancel?"


def test_chatml_check_accepts_chatml(tokenizer):
    check_chatml_template(tokenizer)
    assert CHATML_EXAMPLE.endswith("<|im_start|>assistant\n")


def test_chatml_check_rejects_another_template(tokenizer):
    tokenizer.chat_template = "{% for m in messages %}{{ m['content'] }}{% endfor %}"
    with pytest.raises(ValueError, match="ChatML"):
        check_chatml_template(tokenizer)


def test_answer_ends_with_the_stop_token(tokenizer):
    assert render_answer(tokenizer, MESSAGES) == '{"intent":"rules"}<|im_end|>'


def test_only_the_answer_counts_for_the_loss(tokenizer):
    example = encode_example(tokenizer, MESSAGES, max_length=200)
    learned = [i for i in example["labels"] if i != IGNORE_INDEX]
    answer_ids = tokenizer('{"intent":"rules"}<|im_end|>', add_special_tokens=False)["input_ids"]
    assert learned == answer_ids
    assert example["labels"][: len(example["labels"]) - len(answer_ids)] == [IGNORE_INDEX] * (
        len(example["labels"]) - len(answer_ids)
    )
    assert len(example["input_ids"]) == len(example["labels"])


def test_too_long_examples_are_rejected_instead_of_cut(tokenizer):
    with pytest.raises(ValueError, match="max_length"):
        encode_example(tokenizer, MESSAGES, max_length=5)


def test_collate_pads_to_the_longest_example():
    batch = [
        {"input_ids": [1, 2, 3], "labels": [-100, 2, 3]},
        {"input_ids": [4], "labels": [4]},
    ]
    result = collate(batch, pad_token_id=0)
    assert result["input_ids"].tolist() == [[1, 2, 3], [4, 0, 0]]
    assert result["attention_mask"].tolist() == [[1, 1, 1], [1, 0, 0]]
    assert result["labels"].tolist() == [[-100, 2, 3], [4, -100, -100]]
