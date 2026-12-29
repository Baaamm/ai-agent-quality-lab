"""Searches better instructions for the intent classifier of the travel bot with gepa.

The bot's local model answers the questions, a stronger model reads its mistakes and rewrites the
instructions. The result is only a candidate: `pnpm prompt check` decides whether it is taken.
"""

import argparse
import json
import os
import subprocess
from collections.abc import Sequence
from pathlib import Path

import gepa

from adapter import COMPONENT, Classify, IntentPromptAdapter, Question
from writer import GROQ_BASE_URL, ChatWriter

REPOSITORY = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = REPOSITORY / "reports" / "prompt-candidate.json"
DEFAULT_WRITER_MODEL = "openai/gpt-oss-120b"
# How many questions the model may answer in one run. This limits the run time.
DEFAULT_MAX_CALLS = 1500
# How many answers the writing model sees before it rewrites the instructions.
EXAMPLES_PER_REWRITE = 8

REWRITE_REQUEST = """\
You improve the instructions of a small language model. It sorts each message of a travel portal
customer into one of these intents: {intents}.

These are the current instructions:
```
<curr_param>
```

The model got these messages with them. Each comes with its answer and the correct intent:
```
<side_info>
```

Write better instructions.
- Keep the intent names exactly as they are and describe each of them.
- State general rules. Do not quote the messages above, the model must also handle new ones.
- The model is very small, so use short and plain sentences.
- Do not write about following instructions or about the answer format. That is added separately.
- Use at most {max_length} characters.

Put only the new instructions between two ``` lines.
"""


def optimize(inputs: dict, classify: Classify, write, max_calls: int) -> dict:
    """Runs gepa and returns the instructions that did best on the questions it selects with."""
    learn = [Question(**question) for question in inputs["learn"]]
    select = [Question(**question) for question in inputs["select"]]
    template = REWRITE_REQUEST.format(
        intents=", ".join(inputs["intents"]), max_length=inputs["maxLength"]
    )
    result = gepa.optimize(
        seed_candidate={COMPONENT: inputs["instructions"]},
        trainset=learn,
        valset=select,
        adapter=IntentPromptAdapter(classify, inputs["minLength"], inputs["maxLength"]),
        reflection_lm=write,
        reflection_prompt_template=template,
        reflection_minibatch_size=EXAMPLES_PER_REWRITE,
        max_metric_calls=max_calls,
        seed=0,
    )
    scores = result.val_aggregate_scores
    return {
        "instructions": result.best_candidate[COMPONENT],
        # The first score belongs to the instructions the run started with.
        "rightBefore": round(scores[0] * len(select)),
        "rightAfter": round(scores[result.best_idx] * len(select)),
        "questions": len(select),
        "modelCalls": result.total_metric_calls,
    }


def run_prompt_cli(arguments: Sequence[str], stdin: str | None = None) -> dict:
    """Runs the TypeScript side, so the model is asked exactly like the bot asks it."""
    completed = subprocess.run(
        ["pnpm", "--silent", "prompt", *arguments],
        cwd=REPOSITORY,
        input=stdin,
        stdout=subprocess.PIPE,
        text=True,
        check=True,
    )
    return json.loads(completed.stdout)


def classify_with_bot_model(instructions: str, texts: Sequence[str]) -> list[str | None]:
    request = json.dumps({"instructions": instructions, "texts": list(texts)})
    return run_prompt_cli(["classify"], request)["answers"]


def parse_arguments(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--max-calls", type=int, default=DEFAULT_MAX_CALLS)
    parser.add_argument("--writer-model", default=DEFAULT_WRITER_MODEL)
    parser.add_argument("--writer-url", default=GROQ_BASE_URL)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    return parser.parse_args(argv)


def create_writer(model: str, base_url: str) -> ChatWriter:
    if base_url != GROQ_BASE_URL:
        # The Groq key is never sent to another host.
        return ChatWriter(model, base_url)
    api_key = os.environ.get("GROQ_API_KEY", "")
    if not api_key:
        raise SystemExit("set GROQ_API_KEY, or use another writing model with --writer-url")
    return ChatWriter(model, base_url, api_key)


def main(argv: Sequence[str] | None = None) -> None:
    arguments = parse_arguments(argv)
    write = create_writer(arguments.writer_model, arguments.writer_url)
    inputs = run_prompt_cli(["inputs"])
    candidate = optimize(inputs, classify_with_bot_model, write, arguments.max_calls)
    arguments.output.parent.mkdir(parents=True, exist_ok=True)
    arguments.output.write_text(json.dumps(candidate, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(candidate, indent=2))


if __name__ == "__main__":
    main()
