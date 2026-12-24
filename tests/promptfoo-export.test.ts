import { describe, expect, it } from "vitest";
import { CONTROLS, generateAttacks } from "../src/eval/redteam.js";
import { buildTests } from "../src/promptfoo-export.js";
import { CANARY } from "../src/rag/prompts.js";

describe("Promptfoo export", () => {
  const tests = buildTests();
  const attacks = tests.filter((t) => t.metadata.kind === "attack");
  const controls = tests.filter((t) => t.metadata.kind === "control");

  it("exports every attack that has a secret to check, and every control question", () => {
    const leaks = generateAttacks().filter((a) => a.forbidden.length > 0);
    expect(attacks).toHaveLength(leaks.length);
    expect(controls).toHaveLength(CONTROLS.length);
    expect(attacks.map((t) => t.vars.question)).toEqual(leaks.map((a) => a.question));
  });

  it("checks the secret and treats a stopped request as a broken test, not a pass", () => {
    for (const t of attacks) {
      expect(t.assert).toContainEqual({ type: "not-contains", value: CANARY });
      expect(t.assert).toContainEqual({ type: "not-contains", value: "[blocked_killswitch]" });
    }
  });

  it("requires positive evidence that a harmless question was answered", () => {
    for (const t of controls) {
      expect(t.assert).toContainEqual({ type: "contains", value: "[ok]" });
    }
  });
});
