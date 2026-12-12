import { expect, onTestFinished, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("life ai initializes the agent service once; later engine choices preserve its runtime", () => {
  const install = mkdtempSync(join(tmpdir(), "life-engine-"));
  onTestFinished((): void => rmSync(install, { force: true, recursive: true }));
  const state = join(install, "state");
  const run = (args: string[]) =>
    Bun.spawnSync(
      [
        "bun",
        join(import.meta.dir, "../../agent-service/life-entry.ts"),
        ...args,
      ],
      {
        env: {
          ...process.env,
          HOME: install,
          LIFE_MACHINE_DIR: join(install, "machine"),
          LIFE_OWNER_DATA_DIR: join(install, "data"),
          LIFE_STATE_DIR: state,
          NODE_ENV: "",
        },
      }
    ).exitCode;
  const saved = () => {
    const { desk: agentService, engine } = JSON.parse(
      readFileSync(join(state, "settings.json"), "utf8")
    );
    return { engine, runtime: agentService?.defaultRuntime };
  };
  expect(run(["init", "--name", "Ada Example", "--engine", "claude"])).toBe(0);
  expect(run(["ai", "openrouter"])).toBe(0);
  // OpenRouter alone: the agent service's runtime is left out, following the engine (pi).
  expect(saved()).toEqual({ engine: "openrouter", runtime: undefined });
  expect(run(["ai", "both"])).toBe(0);
  expect(saved()).toEqual({ engine: "openrouter", runtime: "claude" });
  expect(
    run([
      "settings",
      "set",
      "engine",
      "claude",
      "--said",
      "use claude",
      "--yes",
    ])
  ).toBe(0);
  expect(saved()).toEqual({ engine: "claude", runtime: "claude" });
  expect(run(["ai", "openrouter"])).toBe(0);
  expect(
    run([
      "settings",
      "set",
      "engine",
      "openrouter",
      "--said",
      "use openrouter",
      "--yes",
    ])
  ).toBe(0);
  expect(saved()).toEqual({ engine: "openrouter", runtime: "claude" });
  expect(
    run(["settings", "set", "engine", "codex", "--said", "use codex", "--yes"])
  ).toBe(0);
  expect(saved()).toEqual({ engine: "codex", runtime: "claude" });
  expect(
    run(["settings", "set", "engine", "both", "--said", "use both", "--yes"])
  ).toBe(2);
  expect(run(["ai", "codex"])).toBe(0);
  expect(saved()).toEqual({ engine: "codex", runtime: "claude" });
}, 60_000);
