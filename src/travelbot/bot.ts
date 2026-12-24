import { type BaseCheckpointSaver, Command, MemorySaver } from "@langchain/langgraph";
import { type Advisor, createAdvisor, type ToolUse } from "./advise.js";
import type { BotConfig } from "./config.js";
import { type BotGraph, buildGraph } from "./graph.js";
import { MemoryStore, type Store } from "./store.js";
import { createUnderstander, type Understander } from "./understand.js";

export interface Turn {
  reply: string;
  /** Nodes that ran in this turn, in order. This is the trajectory the tests check. */
  path: string[];
  waitingForConfirmation: boolean;
  /** Tools the model chose, if this turn went through "advise". */
  tools?: string[];
  calls?: ToolUse[];
}

export class Bot {
  private readonly graph: BotGraph;
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    config: BotConfig,
    readonly store: Store = new MemoryStore(),
    checkpointer: BaseCheckpointSaver = new MemorySaver(),
    understand: Understander = createUnderstander(config),
    advise: Advisor | undefined = createAdvisor(config, store),
  ) {
    this.graph = buildGraph({ config, store, understand, checkpointer, advise });
  }

  /** Turns of one session run one after another (per process). */
  send(sessionId: string, text: string): Promise<Turn> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve();
    const next = previous.then(
      () => this.run(sessionId, text),
      () => this.run(sessionId, text),
    );
    this.queues.set(sessionId, next);
    const done = () => {
      if (this.queues.get(sessionId) === next) {
        this.queues.delete(sessionId);
      }
    };
    next.then(done, done);
    return next;
  }

  private async run(sessionId: string, text: string): Promise<Turn> {
    const config = { configurable: { thread_id: sessionId } };
    const before = await this.graph.getState(config);
    const input = (
      before.next.includes("confirm") ? new Command({ resume: text }) : { text }
    ) as Parameters<BotGraph["stream"]>[0];
    const path: string[] = [];
    for await (const step of await this.graph.stream(input, { ...config, streamMode: "updates" })) {
      path.push(...Object.keys(step).filter((node) => node !== "__interrupt__"));
    }
    const after = await this.graph.getState(config);
    const values = after.values as { reply?: string; calls?: ToolUse[] };
    const calls = values.calls ?? [];
    return {
      ...(path.includes("advise") ? { tools: calls.map((call) => call.name), calls } : {}),
      reply: values.reply ?? "",
      path,
      waitingForConfirmation: after.next.includes("confirm"),
    };
  }
}
