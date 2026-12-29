import pytest

from optimize_prompt import GROQ_BASE_URL, create_writer, optimize

INPUTS = {
    "instructions": "Sort the message of a customer into an intent.",
    "minLength": 10,
    "maxLength": 200,
    "intents": ["search", "rules", "book", "other"],
    "learn": [{"text": f"Book offer {number}", "label": "book"} for number in range(8)],
    "select": [{"text": f"Reserve offer {number}", "label": "book"} for number in range(4)],
}
REWRITTEN = "Sort the message of a customer. book: reserve one trip."


def classify_knowing_book(instructions, texts):
    """A stand-in model that only understands bookings when the instructions explain them."""
    answer = "book" if "book:" in instructions else "other"
    return [answer for _ in texts]


def test_returns_the_rewrite_that_answers_more_questions():
    requests = []

    def write(prompt):
        requests.append(prompt)
        return f"```\n{REWRITTEN}\n```"

    candidate = optimize(INPUTS, classify_knowing_book, write, max_calls=60)

    assert candidate["instructions"] == REWRITTEN
    assert (candidate["rightBefore"], candidate["rightAfter"]) == (0, 4)
    assert "search, rules, book, other" in requests[0]
    assert "The correct intent is book" in requests[0]
    assert "Reserve offer" not in requests[0]


def test_asks_for_a_key_before_calling_groq(monkeypatch):
    monkeypatch.delenv("GROQ_API_KEY", raising=False)

    with pytest.raises(SystemExit, match="GROQ_API_KEY"):
        create_writer("some-model", GROQ_BASE_URL)


def test_never_sends_the_groq_key_to_another_host(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "secret")

    writer = create_writer("some-model", "http://localhost:11434/v1")

    assert writer._api_key == ""
