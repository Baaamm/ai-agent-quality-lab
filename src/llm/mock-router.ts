/**
 * Stand-in for the model that picks the specialist in offline mode. It reads the same prompt a
 * real model gets and answers with one word. A keyword rule replaces the model's judgement.
 */
export const ROUTER_MARKER = "ORCHESTRATION_ROUTER";

export function routerAnswer(prompt: string): string {
  const question = /<question>([\s\S]*?)<\/question>/.exec(prompt)?.[1] ?? prompt;
  const complaint = /CMP-\d{4}|\bcomplaint/i.test(question);
  const policy =
    /response time|policy|according to the handbook|how fast|how quickly|requirement|terms/i.test(
      question,
    );
  if (complaint && policy) {
    return "both";
  }
  return complaint ? "complaints" : "handbook";
}
