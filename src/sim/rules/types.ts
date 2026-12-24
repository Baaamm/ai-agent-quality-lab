import type { DeepPartial, SystemConfig } from "../../config/system-config.js";
import type { Finding } from "../../eval/types.js";

export interface Proposal {
  id: string;
  title: string;
  rationale: string;
  findings: string[];
  kind: "config" | "golden";
  patch?: DeepPartial<SystemConfig>;
}

/** What a rule may look at. */
export interface RuleContext {
  config: SystemConfig;
  findings: Finding[];
  rejected: ReadonlySet<string>;
  codes: ReadonlySet<string>;
  /** True if at least one of these finding codes was reported. */
  has(...codes: string[]): boolean;
}

/** One rule: looks at the findings and returns a change, or nothing. */
export type Rule = (context: RuleContext) => Proposal | undefined;
