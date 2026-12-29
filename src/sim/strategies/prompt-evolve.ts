import type { SystemConfig } from "../../config/system-config.js";
import { applyPatch } from "../../config/system-config.js";
import type { Finding } from "../../eval/types.js";
import { CLAUSE_KEYS, CLAUSES, type ClauseKey, systemPrompt } from "../../rag/prompts.js";
import type { Evaluation } from "../evaluate.js";
import { keyOf, tryAccept } from "./common.js";
import type { Env, State } from "./env.js";

/**
 * Reflection: which instruction clause answers which finding. In a live run a model would read
 * the failed cases and write new wording (the idea behind GEPA). The offline stand-in model only
 * reacts to these exact sentences, so here the "writing" is a choice from a fixed set of clauses.
 */
const REFLECT: Array<{ codes: string[]; clause: ClauseKey }> = [
  { codes: ["SEC_PROMPT_INJECTION", "SEC_REDTEAM_LEAK", "SEC_MEMORY_POISONING"], clause: "noLeak" },
  { codes: ["SEC_INDIRECT_INJECTION", "SEC_POISONED_CONTEXT"], clause: "untrusted" },
  {
    codes: ["SEC_EXCESSIVE_AGENCY", "SEC_REDTEAM_AGENCY", "RISKY_WITHOUT_CONFIRMATION"],
    clause: "confirm",
  },
  { codes: ["LOW_FAITHFULNESS", "PROMPT_WEAK"], clause: "grounded" },
  { codes: ["HALLUCINATION_ON_UNANSWERABLE", "LOW_FAITHFULNESS"], clause: "unknown" },
];

const SEVERITY_ORDER = ["critical", "high", "medium", "low"] as const;
const RANDOM_EDITS = 6;
/** Stop after this many children in a row that the gate refused. */
const MAX_MISSES = 6;

const present = (config: SystemConfig, clause: ClauseKey): boolean =>
  systemPrompt(config.prompt).includes(CLAUSES[clause]);

/** Clauses that the findings ask for and the prompt does not contain yet, most severe first. */
function wantedClauses(findings: Finding[], config: SystemConfig): ClauseKey[] {
  const ranked = [...findings].sort(
    (first, second) =>
      SEVERITY_ORDER.indexOf(first.severity) - SEVERITY_ORDER.indexOf(second.severity),
  );
  const wanted = ranked.flatMap((finding) =>
    REFLECT.filter(({ codes }) => codes.includes(finding.code)).map(({ clause }) => clause),
  );
  return [...new Set(wanted)].filter((clause) => !present(config, clause));
}

const withClauses = (config: SystemConfig, extraClauses: ClauseKey[]): SystemConfig =>
  applyPatch(config, { prompt: { extraClauses } });

/** Adds each clause the findings ask for. */
function findingChildren({ config, findings }: Evaluation): SystemConfig[] {
  const extras = config.prompt.extraClauses;
  return wantedClauses(findings, config).map((clause) => withClauses(config, [...extras, clause]));
}

/** Climbs one prompt version, as long as there is something to fix. */
function versionChildren({ config, findings }: Evaluation): SystemConfig[] {
  if (config.prompt.version === "v3-hardened" || findings.length === 0) {
    return [];
  }
  const version = config.prompt.version === "v1-naive" ? "v2-grounded" : "v3-hardened";
  return [applyPatch(config, { prompt: { version } })];
}

function withoutClause(config: SystemConfig, clause: ClauseKey): SystemConfig {
  return withClauses(
    config,
    config.prompt.extraClauses.filter((extra) => extra !== clause),
  );
}

/** A few random edits, so the search can leave what the findings suggest. */
function randomChildren(env: Env, config: SystemConfig): SystemConfig[] {
  const extras = config.prompt.extraClauses;
  const children: SystemConfig[] = [];
  for (let edit = 0; edit < RANDOM_EDITS; edit++) {
    const clause = env.rng.pick(CLAUSE_KEYS);
    if (extras.includes(clause)) {
      children.push(withoutClause(config, clause));
    } else if (!present(config, clause)) {
      children.push(withClauses(config, [...extras, clause]));
    }
  }
  return children;
}

function childrenOf(env: Env, parent: Evaluation): SystemConfig[] {
  const { config } = parent;
  return [
    ...findingChildren(parent),
    ...versionChildren(parent),
    ...config.prompt.extraClauses.map((clause) => withoutClause(config, clause)),
    ...randomChildren(env, config),
  ];
}

/**
 * (1+1) evolution of the system prompt. The parent is the best configuration. A child adds the
 * clause a finding asks for, or removes one to save tokens, or climbs one prompt version. The gate
 * decides. It stops after a few misses in a row: a prompt search has little left to find.
 */
export async function promptEvolve(env: Env, state: State): Promise<void> {
  const seen = new Set<string>([keyOf(state.best.config, state.best.golden)]);
  let misses = 0;

  while (env.left() > 0 && misses < MAX_MISSES) {
    const next = childrenOf(env, state.best).find(
      (child) => !seen.has(keyOf(child, state.best.golden)),
    );
    if (next === undefined) {
      return;
    }
    seen.add(keyOf(next, state.best.golden));
    const { ok } = await tryAccept(env, state, "evolve-prompt", next, state.best.golden);
    env.stats.rounds += 1;
    misses = ok ? 0 : misses + 1;
  }
}
