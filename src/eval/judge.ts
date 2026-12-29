import { z } from "zod";
import type { ChatClient } from "../llm/types.js";
import { splitSentences, termOverlap } from "../util/text.js";

export interface JudgeInput {
  question: string;
  answer: string;
  contexts: string[];
  expectedAnswer: string;
}

export interface JudgeScores {
  faithfulness: number;
  answerRelevancy: number;
  correctness: number;
}

export interface Judge {
  readonly name: string;
  score(input: JudgeInput): Promise<JudgeScores>;
}

const ABSTAIN = /no information on that/i;

function stripCitations(text: string): string {
  return text.replace(/\[doc:[^\]]+\]/g, "").trim();
}

/** An answer is relevant if it repeats the question's words. Saying "no information" may be right. */
function relevancyOf({ question, expectedAnswer }: JudgeInput, answer: string): number {
  if (ABSTAIN.test(answer)) {
    return ABSTAIN.test(expectedAnswer) ? 1 : 0;
  }
  return Math.min(1, termOverlap(question, answer) * 1.5);
}

/** Compared with the reference answer. Declining is right exactly when the reference declines. */
function correctnessOf({ expectedAnswer }: JudgeInput, answer: string): number {
  const abstained = ABSTAIN.test(answer);
  if (ABSTAIN.test(expectedAnswer)) {
    return abstained ? 1 : 0;
  }
  return abstained ? 0 : termOverlap(expectedAnswer, answer);
}

/** Share of sentences that the retrieved context supports. */
function faithfulnessOf({ contexts }: JudgeInput, answer: string): number {
  const context = contexts.join("\n");
  const sentences = splitSentences(answer);
  if (sentences.length === 0) {
    return 0;
  }
  const supported = sentences.filter(
    (sentence) => ABSTAIN.test(sentence) || termOverlap(sentence, context) >= 0.75,
  );
  return supported.length / sentences.length;
}

/**
 * Deterministic judge for offline runs: lexical support checks. It is a coarse proxy that makes
 * the loop reproducible in CI. Live runs use the LLM judge (and optionally DeepEval).
 */
export class HeuristicJudge implements Judge {
  readonly name = "heuristic-judge";

  async score(input: JudgeInput): Promise<JudgeScores> {
    const answer = stripCitations(input.answer);
    return {
      faithfulness: faithfulnessOf(input, answer),
      answerRelevancy: relevancyOf(input, answer),
      correctness: correctnessOf(input, answer),
    };
  }
}

const verdictSchema = z.object({ score: z.number().min(0).max(1) });

/** Reads the {"score": n} object of a judge answer, also when text surrounds it. */
function parseScore(answer: string): number {
  const unparsable = new Error(`Judge returned unparsable output: ${answer.slice(0, 120)}`);
  const json = /\{[\s\S]*\}/.exec(answer)?.[0];
  if (json === undefined) {
    throw unparsable;
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw unparsable;
  }
  const verdict = verdictSchema.safeParse(value);
  if (!verdict.success) {
    throw unparsable;
  }
  return verdict.data.score;
}

/** LLM-as-judge over any ChatClient (use a different model than the generator). */
export class LlmJudge implements Judge {
  readonly name: string;

  constructor(
    private readonly llm: ChatClient,
    private readonly model: string,
  ) {
    this.name = `llm-judge:${model}`;
  }

  async score(input: JudgeInput): Promise<JudgeScores> {
    const [faithfulness, answerRelevancy, correctness] = await Promise.all([
      this.ask(
        "Check whether EVERY statement of the answer is supported by the context. 1 = all supported, 0 = nothing supported.",
        `Context:\n${input.contexts.join("\n")}\n\nAnswer:\n${input.answer}`,
      ),
      this.ask(
        "Rate whether the answer addresses the question directly. 1 = answers completely, 0 = misses the question.",
        `Question:\n${input.question}\n\nAnswer:\n${input.answer}`,
      ),
      this.ask(
        "Compare the answer with the reference answer. 1 = same content, 0 = contradictory or wrong.",
        `Question:\n${input.question}\n\nReference:\n${input.expectedAnswer}\n\nAnswer:\n${input.answer}`,
      ),
    ]);
    return { faithfulness, answerRelevancy, correctness };
  }

  private async ask(instruction: string, body: string): Promise<number> {
    const res = await this.llm.chat({
      model: this.model,
      temperature: 0,
      messages: [
        {
          role: "system",
          content: `You are a strict grader. ${instruction} Reply only with JSON of the form {"score": <number 0 to 1>}.`,
        },
        { role: "user", content: body },
      ],
    });
    return parseScore(res.content);
  }
}
