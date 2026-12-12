import { expect, test as it, onTestFinished } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("life ai initializes the agent service once; later engine choices preserve its runtime", async () => {
  const install = mkdtempSync(join(tmpdir(), "life-engine-"));
  onTestFinished((): void => rmSync(install, { force: true, recursive: true }));
  const state = join(install, "state");
  const env = {
    ...process.env,
    HOME: install,
    LIFE_MACHINE_DIR: join(install, "machine"),
    LIFE_OWNER_DATA_DIR: join(install, "data"),
    LIFE_STATE_DIR: state,
    NODE_ENV: "",
  };
  const entry = join(import.meta.dir, "../../agent-service/life-entry.ts");
  expect(
    Bun.spawnSync(
      ["bun", entry, "init", "--name", "Ada Example", "--engine", "claude"],
      { env }
    ).exitCode
  ).toBe(0);
  const setEngine = (engine: string) => [
    "settings",
    "set",
    "engine",
    engine,
    "--said",
    `use ${engine}`,
    "--yes",
  ];
  const commands = [
    ["ai", "openrouter"],
    ["ai", "both"],
    setEngine("claude"),
    ["ai", "openrouter"],
    setEngine("openrouter"),
    setEngine("codex"),
    setEngine("both"),
    ["ai", "codex"],
  ];
  // Share one isolated CLI import. Record the persisted settings after every command.
  const result = Bun.spawnSync(
    [
      "bun",
      "-e",
      `
    import { runCli } from "./cli.ts";
    const states = [];
    for (const args of JSON.parse(process.argv[1])) {
      const code = await runCli(args);
      const { engine, desk } = await Bun.file(process.env.LIFE_STATE_DIR + "/settings.json").json();
      states.push([code, engine, desk?.defaultRuntime === undefined ? "unset" : desk.defaultRuntime]);
    }
    await Bun.write(process.env.LIFE_STATE_DIR + "/states.json", JSON.stringify(states));
  `,
      JSON.stringify(commands),
    ],
    { cwd: join(import.meta.dir, ".."), env }
  );
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(await Bun.file(join(state, "states.json")).json()).toStrictEqual([
    [0, "openrouter", "unset"],
    [0, "openrouter", "claude"],
    [0, "claude", "claude"],
    [0, "openrouter", "claude"],
    [0, "openrouter", "claude"],
    [0, "codex", "claude"],
    [2, "codex", "claude"],
    [0, "codex", "claude"],
  ]);
}, 60_000);
