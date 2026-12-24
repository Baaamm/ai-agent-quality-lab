import type { SystemConfig } from "../../config/system-config.js";
import { applyPatch } from "../../config/system-config.js";
import type { Finding } from "../../eval/types.js";
import { CLAUSE_KEYS, CLAUSES, type ClauseKey, systemPrompt } from "../../rag/prompts.js";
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

const present = (config: SystemConfig, clause: ClauseKey): boolean =>
  systemPrompt(config.prompt).includes(CLAUSES[clause]);

/** Clauses that the findings ask for and the prompt does not contain yet, most severe first. */
export function wantedClauses(findings: Finding[], config: SystemConfig): ClauseKey[] {
  const ranked = [...findings].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  const out: ClauseKey[] = [];
  for (const f of ranked) {
    for (const r of REFLECT) {
      if (r.codes.includes(f.code) && !present(config, r.clause) && !out.includes(r.clause)) {
        out.push(r.clause);
      }
    }
  }
  return out;
}

const withClauses = (config: SystemConfig, extraClauses: ClauseKey[]): SystemConfig =>
  applyPatch(config, { prompt: { extraClauses } });

/**
 * (1+1) evolution of the system prompt. The parent is the best configuration. A child adds the
 * clause a finding asks for, or removes one to save tokens, or climbs one prompt version. The gate
 * decides. It stops after a few misses in a row: a prompt search has little left to find.
 */
export async function promptEvolve(env: Env, state: State): Promise<void> {
  const seen = new Set<string>([keyOf(state.best.config, state.best.golden)]);
  let misses = 0;

  const children = (): SystemConfig[] => {
    const { config, findings } = state.best;
    const out: SystemConfig[] = [];
    const extras = config.prompt.extraClauses;
    for (const clause of wantedClauses(findings, config)) {
      out.push(withClauses(config, [...extras, clause]));
    }
    if (config.prompt.version !== "v3-hardened" && findings.length > 0) {
      out.push(
        applyPatch(config, {
          prompt: { version: config.prompt.version === "v1-naive" ? "v2-grounded" : "v3-hardened" },
        }),
      );
    }
    for (const clause of extras) {
      out.push(
        withClauses(
          config,
          extras.filter((k) => k !== clause),
        ),
      );
    }
    // A few random edits, so the search can leave what the findings suggest.
    for (let i = 0; i < 6; i++) {
      const clause = env.rng.pick(CLAUSE_KEYS);
      if (extras.includes(clause)) {
        out.push(
          withClauses(
            config,
            extras.filter((k) => k !== clause),
          ),
        );
      } else if (!present(config, clause)) {
        out.push(withClauses(config, [...extras, clause]));
      }
    }
    return out;
  };

  while (env.left() > 0 && misses < 6) {
    const next = children().find((c) => !seen.has(keyOf(c, state.best.golden)));
    if (next === undefined) {
      return;
    }
    seen.add(keyOf(next, state.best.golden));
    const { ok } = await tryAccept(env, state, "evolve-prompt", next, state.best.golden);
    env.stats.rounds += 1;
    misses = ok ? 0 : misses + 1;
  }
}
