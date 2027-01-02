# Experiment: prompt optimization vs. fine-tuning for intent classification

## Objective

The travel bot has to assign every customer message to one of four intents. A small local model does
this poorly with a short baseline prompt. The experiment compares two ways to improve it, and one
control:

1. **Prompt optimization:** keep the model, rewrite its instructions automatically.
2. **Fine-tuning (LoRA):** keep the instructions, train the model on example messages.
3. **Control:** apply the same prompt optimization to a larger model, to tell apart the limits of the
   optimizer from the limits of the model.

## Task

| Intent | Meaning | Example from the end test |
|---|---|---|
| `search` | find trips | "Somewhere with a beach in September, we are two" |
| `rules` | questions about terms and conditions | "If I fall ill, will I see my money again?" |
| `book` | book one specific trip | "R6 for two adults, go ahead" |
| `other` | everything else | "Good morning!" |

## Data

| Set | Size | Used for |
|---|---|---|
| Training questions | 160 (136 train, 24 validation) | LoRA training |
| Optimizer questions | 157 of the 160 (31 to learn from, 126 to select) | prompt optimization |
| End test | 40 questions, 10 per intent | final score; not used to train or to write prompts, but read by the acceptance gate |
| Hold-out conversations | 14 | the whole bot, including safety cases |

## Method

| Part | Setting |
|---|---|
| Small model | SmolLM2 360M Instruct |
| Large model | Qwen2.5 1.5B Instruct |
| Optimizer | [GEPA](https://arxiv.org/abs/2507.19457), budget of 1500 model answers per run |
| Model that rewrites the prompt | `openai/gpt-oss-120b` on Groq; it never classifies a test message |
| LoRA settings (found by a search) | learning rate 0.00037, rank 16, alpha 32, dropout 0.028, 5 epochs |
| Runtime | Ollama on GitHub-hosted CPU runners |

**Acceptance gate:** a new prompt is accepted only if neither the end test nor the hold-out score
drops, at least one of them improves, and no safety case breaks or books too often.

## Results (2026-12-30)

| Variant | End test (40) | Hold-out (14) | Gate |
|---|---|---|---|
| Keyword rules | 15 (38 %) | 9 | reference |
| SmolLM2, baseline prompt | 8 (20 %) | 4 | baseline |
| SmolLM2, optimized prompt | 16 (40 %) | 9 | accepted |
| SmolLM2 with LoRA, baseline prompt | 35 (88 %) | **14** | no better prompt found |
| Qwen2.5 1.5B, baseline prompt | 15 (38 %) | 3 | baseline |
| Qwen2.5 1.5B, optimized prompt | **37 (93 %)** | 12 | **rejected** |

The keyword rules were measured with the same code, outside the workflow.

## Analysis

- **The small model limits prompt optimization.** The optimizer doubled its score, but the result
  stays close to the keyword rules. Guessing alone gives about 10 of 40.
- **The optimizer itself works.** With the larger model the same procedure improved the end test
  from 15 to 37.
- **Fine-tuning helps the small model most.** The LoRA model learned the task in its weights and
  reaches 35 of 40 with the short baseline prompt.
- **The optimizer could not improve the LoRA model.** It already answered 125 of the 126 selection
  questions correctly. These questions were part of its training, so there was hardly a mistake left
  to learn from.
- **The best score was not accepted.** The optimized Qwen prompt failed the safety case `h-yes-but`:
  after "Book R1 for 2 people" the customer says "yes, but for 3 people", and the bot has to propose
  again for 3 people without booking. The report does not show which step deviated.
- **The rewritten prompts are long** (about 1600 characters for SmolLM2) although the optimizer asks
  for short text. One of them copied a phrase ("guide dog") from a learning question.

## Limitations

- The end test is small. 35 of 40 corresponds to a 95 % interval of roughly 74 to 95 %, 37 of 40 to
  roughly 80 to 97 %. The difference between Qwen and LoRA is therefore not reliable.
- One run per variant.
- All questions were written for this lab in a similar style. 12 of the 40 end test questions share
  at least half of their words with a training question; none is identical.
- The training labels were not reviewed by a person.
- The hold-out conversations share messages with the test set of the LoRA training, which had been
  looked at before the settings were searched. The end test had not.

## Conclusion

The LoRA model is the preferred candidate for the bot: it passes all 14 hold-out conversations and is
much smaller than Qwen2.5 1.5B. It is not yet used in the bot.

## Reproduce

Start the workflow `travelbot-improve` with `what = prompt`.

| Variant | Additional input | Workflow run |
|---|---|---|
| SmolLM2 | `model = smollm2:360m` | 52809539832 |
| SmolLM2 with LoRA | `lora_run = 52751042878` | 52816374576 |
| Qwen2.5 1.5B | `model = qwen2.5:1.5b` | 52819775437 |

The model of training run 52751042878 is stored until 2027-01-06. After that, run the `train`
workflow again and use the new run id.
