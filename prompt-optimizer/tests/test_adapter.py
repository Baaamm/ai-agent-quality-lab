from adapter import COMPONENT, IntentPromptAdapter, Question

QUESTIONS = [Question("Show me trips", "search"), Question("Book R1", "book")]


def adapter_answering(*answers):
    return IntentPromptAdapter(lambda instructions, texts: list(answers), 10, 50)


def test_scores_one_point_per_right_intent():
    result = adapter_answering("search", "other").evaluate(QUESTIONS, {COMPONENT: "x" * 20})

    assert result.scores == [1.0, 0.0]
    assert result.trajectories is None


def test_does_not_ask_the_model_for_instructions_of_a_wrong_length():
    def fail(instructions, texts):
        raise AssertionError("the model was asked")

    adapter = IntentPromptAdapter(fail, 10, 50)

    result = adapter.evaluate(QUESTIONS, {COMPONENT: "x" * 51})

    assert result.scores == [0.0, 0.0]


def test_shows_the_writer_the_right_intent_of_every_mistake():
    adapter = adapter_answering("search", None)
    batch = adapter.evaluate(QUESTIONS, {COMPONENT: "x" * 20}, capture_traces=True)

    dataset = adapter.make_reflective_dataset({}, batch, [COMPONENT])

    assert dataset[COMPONENT][1] == {
        "Inputs": "Book R1",
        "Generated Outputs": "no answer",
        "Feedback": "Wrong. The correct intent is book.",
    }
