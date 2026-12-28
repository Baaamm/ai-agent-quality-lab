import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KILL_SWITCH_WINDOW_MS, KillSwitch } from "../src/agent/killswitch.js";
import { loadActiveConfig } from "../src/commands/context.js";
import { BASELINE_CONFIG } from "../src/config/system-config.js";

describe("kill switch window", () => {
  const config = { enabled: true, maxTokensPerWindow: 100, maxViolations: 2 };

  it("forgets tokens and violations of an earlier window", () => {
    let time = 0;
    const killSwitch = new KillSwitch(config, () => time);
    killSwitch.recordTokens(90);
    killSwitch.recordViolation("injection");
    time = KILL_SWITCH_WINDOW_MS;
    killSwitch.recordTokens(90);
    killSwitch.recordViolation("injection");
    expect(killSwitch.isEngaged()).toBe(false);
  });

  it("stays engaged when the window ends", () => {
    let time = 0;
    const killSwitch = new KillSwitch(config, () => time);
    killSwitch.recordTokens(101);
    time = KILL_SWITCH_WINDOW_MS;
    killSwitch.recordTokens(1);
    expect(killSwitch.isEngaged()).toBe(true);
  });
});

describe("active config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses a requested file that is missing", async () => {
    vi.stubEnv("CONFIG_FILE", "/nonexistent/config.json");
    await expect(loadActiveConfig()).rejects.toThrow("Cannot load the config");
  });

  it("refuses a broken file", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "config-")), "config.json");
    await writeFile(file, "{}");
    vi.stubEnv("CONFIG_FILE", file);
    await expect(loadActiveConfig()).rejects.toThrow("Cannot load the config");
  });

  it("returns the baseline only on request", async () => {
    vi.stubEnv("CONFIG_FILE", "baseline");
    await expect(loadActiveConfig()).resolves.toBe(BASELINE_CONFIG);
  });
});
