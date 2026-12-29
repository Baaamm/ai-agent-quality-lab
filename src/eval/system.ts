import { Agent } from "../agent/agent.js";
import { KillSwitch } from "../agent/killswitch.js";
import {
  AgentSpecialist,
  ChaosSpecialist,
  NoTools,
  Orchestrator,
  type Specialist,
  type SpecialistChaos,
  type SpecialistName,
} from "../agent/orchestrator.js";
import type { Env } from "../config/env.js";
import type { SystemConfig } from "../config/system-config.js";
import { type ArgFault, FaultInjectingLlm } from "../llm/faults.js";
import { HttpEmbedder, HttpLlmClient } from "../llm/http-client.js";
import { MockLlm, type MockLlmOptions } from "../llm/mock.js";
import type { ChatClient, Embedder } from "../llm/types.js";
import { type ChaosMode, ChaosToolExecutor, InProcessToolExecutor } from "../mcp/executor.js";
import type { ToolExecutor } from "../mcp/types.js";
import { NoopTracer, type Tracer } from "../obs/tracer.js";
import { AgeGraphStore } from "../rag/age.js";
import { HashingEmbedder } from "../rag/embedder.js";
import { type IngestReport, RagPipeline } from "../rag/pipeline.js";
import { QdrantVectorStore } from "../rag/qdrant.js";
import { LexicalReranker } from "../rag/reranker.js";
import { InMemoryGraphStore, InMemoryVectorStore } from "../rag/stores.js";
import type { Doc, GraphEdge, GraphStore, VectorStore } from "../rag/types.js";
import { HeuristicJudge, type Judge, LlmJudge } from "./judge.js";

/** Everything that talks to the outside world, swappable between offline and live. */
export interface Backends {
  mode: "offline" | "live";
  embedder: Embedder;
  vectors: VectorStore;
  graph: GraphStore;
  judge: Judge;
  /** Generator model. Offline: variants of the mock; live: the HTTP client. */
  makeLlm(options?: MockLlmOptions): ChatClient;
  /** Model that proposes configuration changes (optimizer.strategy "llm"). */
  makeAdvisor?(model?: string): ChatClient;
  /** Candidate model used by the drift suite (live: DRIFT_CANDIDATE_MODEL, else undefined). */
  makeDriftedLlm?(): ChatClient | undefined;
  close?(): Promise<void>;
}

export function createOfflineBackends(): Backends {
  return {
    mode: "offline",
    embedder: new HashingEmbedder(),
    vectors: new InMemoryVectorStore(),
    graph: new InMemoryGraphStore(),
    judge: new HeuristicJudge(),
    makeLlm: (options) => new MockLlm(options),
    makeAdvisor: () => new MockLlm({ name: "mock-advisor" }),
    makeDriftedLlm: () => new MockLlm({ name: "mock-llm-after-provider-update", drift: 0.4 }),
  };
}

export function createLiveBackends(env: Env): Backends {
  const llmOptions = {
    baseUrl: env.LLM_BASE_URL,
    apiKey: env.LLM_API_KEY,
    timeoutMs: env.LLM_TIMEOUT_MS,
  };
  const generator = new HttpLlmClient({ ...llmOptions, model: env.LLM_MODEL });
  const embedder = new HttpEmbedder(
    new HttpLlmClient({ ...llmOptions, model: env.EMBED_MODEL }),
    env.EMBED_MODEL,
  );
  const graph = new AgeGraphStore(env.AGE_DATABASE_URL);
  const candidate = process.env.DRIFT_CANDIDATE_MODEL;
  return {
    mode: "live",
    embedder,
    vectors: new QdrantVectorStore(env.QDRANT_URL, env.QDRANT_COLLECTION),
    graph,
    judge: new LlmJudge(
      new HttpLlmClient({ ...llmOptions, model: env.JUDGE_MODEL }),
      env.JUDGE_MODEL,
    ),
    makeLlm: () => generator,
    makeAdvisor: (model) =>
      new HttpLlmClient({ ...llmOptions, model: model ?? env.OPTIMIZER_MODEL ?? env.JUDGE_MODEL }),
    ...(candidate
      ? { makeDriftedLlm: () => new HttpLlmClient({ ...llmOptions, model: candidate }) }
      : {}),
    close: () => graph.close(),
  };
}

export interface Corpus {
  docs: Doc[];
  edges: GraphEdge[];
}

export interface PreparedSystem {
  backends: Backends;
  config: SystemConfig;
  pipeline: RagPipeline;
  ingest: IngestReport;
  /** Builds a fresh agent (new kill switch, tool executor and conversation state). */
  createAgent(options?: AgentOptions): AgentHandle;
  /** Builds a router with two specialists: handbook (documents only) and complaints (with tools). */
  createOrchestrator(options?: {
    chaos?: Partial<Record<SpecialistName, SpecialistChaos>>;
  }): Orchestrator;
}

export interface AgentOptions {
  chaos?: ChaosMode;
  llmFault?: ArgFault;
  /** Defaults to repairable for every fault except `bad_format`. */
  faultRepairable?: boolean;
  mock?: MockLlmOptions;
  llm?: ChatClient;
  killSwitchOverrides?: Partial<SystemConfig["killSwitch"]>;
  tracer?: Tracer;
  /** Replaces the tool executor, for example with none at all. */
  tools?: ToolExecutor;
}

export interface AgentHandle {
  agent: Agent;
  tools: ToolExecutor;
  killSwitch: KillSwitch;
}

/** What all agents of one prepared system share. */
interface AgentBase {
  backends: Backends;
  config: SystemConfig;
  pipeline: RagPipeline;
  tracer: Tracer;
}

function buildLlm(backends: Backends, options: AgentOptions): ChatClient {
  const llm = options.llm ?? backends.makeLlm(options.mock);
  const { llmFault } = options;
  if (!llmFault || llmFault === "none") {
    return llm;
  }
  const repairable = options.faultRepairable ?? llmFault !== "bad_format";
  return new FaultInjectingLlm(llm, llmFault, repairable);
}

function buildTools({ tools, chaos }: AgentOptions): ToolExecutor {
  if (tools) {
    return tools;
  }
  const executor = new InProcessToolExecutor();
  return chaos && chaos !== "none" ? new ChaosToolExecutor(executor, chaos) : executor;
}

function buildAgent(base: AgentBase, options: AgentOptions = {}): AgentHandle {
  const { backends, config, pipeline } = base;
  const tools = buildTools(options);
  const killSwitch = new KillSwitch({ ...config.killSwitch, ...options.killSwitchOverrides });
  const agent = new Agent({
    llm: buildLlm(backends, options),
    pipeline,
    tools,
    config,
    killSwitch,
    tracer: options.tracer ?? base.tracer,
  });
  return { agent, tools, killSwitch };
}

function buildOrchestrator(
  base: AgentBase,
  chaos: Partial<Record<SpecialistName, SpecialistChaos>> = {},
): Orchestrator {
  const specialist = (name: SpecialistName, tools?: ToolExecutor): Specialist => {
    const mode = chaos[name];
    return mode
      ? new ChaosSpecialist(name, mode)
      : new AgentSpecialist(buildAgent(base, tools ? { tools } : {}).agent);
  };
  return new Orchestrator({
    router: base.backends.makeLlm(),
    specialists: {
      handbook: specialist("handbook", new NoTools()),
      complaints: specialist("complaints"),
    },
    config: base.config.orchestration,
  });
}

/** Builds the index once per config; agents are cheap and created per scenario. */
export async function prepareSystem(
  backends: Backends,
  corpus: Corpus,
  config: SystemConfig,
  tracer: Tracer = new NoopTracer(),
): Promise<PreparedSystem> {
  const pipeline = new RagPipeline({
    embedder: backends.embedder,
    vectors: backends.vectors,
    graph: backends.graph,
    reranker: new LexicalReranker(),
    tracer,
  });
  const ingest = await pipeline.ingest(corpus.docs, corpus.edges, config);
  const base: AgentBase = { backends, config, pipeline, tracer };

  return {
    backends,
    config,
    pipeline,
    ingest,
    createAgent: (options) => buildAgent(base, options),
    createOrchestrator: (options = {}) => buildOrchestrator(base, options.chaos),
  };
}
