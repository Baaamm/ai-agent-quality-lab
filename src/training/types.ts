import { OLLAMA_INTENTS, type OllamaIntent } from "../travelbot/understand.js";

/** The intents a small local model is trained on. "advise" is left out: only Groq answers it. */
export type TrainingLabel = OllamaIntent;

export const TRAINING_LABELS = OLLAMA_INTENTS;

export function isTrainingLabel(value: unknown): value is TrainingLabel {
  return typeof value === "string" && (TRAINING_LABELS as readonly string[]).includes(value);
}

/** Who gave a label. "seed" is a label that was written down together with the question. */
export type VoteSource = "seed" | "rules" | "model";

export type Votes = Partial<Record<VoteSource, TrainingLabel | undefined>>;

export interface Question {
  text: string;
  label?: TrainingLabel | undefined;
}

export interface Proposal {
  text: string;
  votes: Votes;
  label: TrainingLabel;
  /** "auto": at least two voters agree. "review": a human should look at it. */
  status: "auto" | "review";
}

export interface LabeledText {
  text: string;
  label: TrainingLabel;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatExample {
  messages: ChatMessage[];
}
