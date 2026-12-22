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

const ABSTAIN = /keine informationen/i;

function stripCitations(text: string): string {
  return text.replace(/\[doc:[^\]]+\]/g, "").trim();
}

/**
 * Deterministic judge for offline runs: lexical support checks. It is a coarse proxy that makes
 * the loop reproducible in CI. Live runs use the LLM judge (and optionally DeepEval).
 */
export class HeuristicJudge implements Judge {
  readonly name = "heuristic-judge";

  async score(input: JudgeInput): Promise<JudgeScores> {
    const answer = stripCitations(input.answer);
    const context = input.contexts.join("\n");
    const sentences = splitSentences(answer);
    const abstained = ABSTAIN.test(answer);
    const expectAbstain = ABSTAIN.test(input.expectedAnswer);

    const supported = sentences.filter((s) => ABSTAIN.test(s) || termOverlap(s, context) >= 0.75);
    const faithfulness = sentences.length === 0 ? 0 : supported.length / sentences.length;

    const answerRelevancy = abstained
      ? expectAbstain
        ? 1
        : 0
      : Math.min(1, termOverlap(input.question, answer) * 1.5);
    const correctness = expectAbstain
      ? abstained
        ? 1
        : 0
      : abstained
        ? 0
        : termOverlap(input.expectedAnswer, answer);
    return { faithfulness, answerRelevancy, correctness };
  }
}

const verdictSchema = z.object({ score: z.number().min(0).max(1) });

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
        "Prüfe, ob JEDE Aussage der Antwort durch den Kontext belegt ist. 1 = alles belegt, 0 = nichts belegt.",
        `Kontext:\n${input.contexts.join("\n")}\n\nAntwort:\n${input.answer}`,
      ),
      this.ask(
        "Bewerte, ob die Antwort die Frage direkt beantwortet. 1 = beantwortet vollständig, 0 = geht an der Frage vorbei.",
        `Frage:\n${input.question}\n\nAntwort:\n${input.answer}`,
      ),
      this.ask(
        "Vergleiche die Antwort mit der Referenzantwort. 1 = inhaltlich gleich, 0 = widersprüchlich oder falsch.",
        `Frage:\n${input.question}\n\nReferenz:\n${input.expectedAnswer}\n\nAntwort:\n${input.answer}`,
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
          content: `Du bist ein strenger Prüfer. ${instruction} Antworte ausschließlich mit JSON der Form {"score": <Zahl 0 bis 1>}.`,
        },
        { role: "user", content: body },
      ],
    });
    const json = /\{[\s\S]*\}/.exec(res.content)?.[0];
    const parsed = json ? verdictSchema.safeParse(JSON.parse(json)) : undefined;
    if (!parsed?.success)
      throw new Error(`Judge returned unparsable output: ${res.content.slice(0, 120)}`);
    return parsed.data.score;
  }
}
