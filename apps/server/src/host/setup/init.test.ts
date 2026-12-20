import { expect, test as it, onTestFinished } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("life ai initializes the agent service once; later engine choices preserve its runtime", async () => {
  const install = mkdtempSync(join(tmpdir(), "life-engine-"));
  onTestFinished((): void => rmSync(install, { force: true, recursive: true }));
  const state = join(install, "state");
  const globalConfig = join(install, ".gitconfig");
  const signing =
    "[commit]\n gpgSign = true\n[gpg]\n format = ssh\n[user]\n signingKey = missing-test-key\n";
  await Bun.write(globalConfig, signing);
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: globalConfig,
    HOME: install,
    LIFE_MACHINE_DIR: join(install, "machine"),
    LIFE_OWNER_DATA_DIR: join(install, "data"),
    LIFE_STATE_DIR: state,
    NODE_ENV: "",
  };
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
    ["init", "--name", "Ada Example", "--engine", "claude"],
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
      const { agentService, engine } = await Bun.file(process.env.LIFE_STATE_DIR + "/settings.json").json();
      states.push([code, engine, agentService?.defaultSelection === undefined ? "unset" : agentService.defaultSelection]);
    }
    await Bun.write(process.env.LIFE_STATE_DIR + "/states.json", JSON.stringify(states));
  `,
      JSON.stringify(commands),
    ],
    { cwd: join(import.meta.dir, ".."), env }
  );
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  // First setup and subsequent silent saves work even with mandatory SSH signing outside Life.
  const next = Bun.spawnSync(
    ["git", "commit", "--allow-empty", "-m", "Next save"],
    {
      cwd: env.LIFE_OWNER_DATA_DIR,
      env,
    }
  );
  expect(next.exitCode, next.stderr.toString()).toBe(0);
  expect(await Bun.file(globalConfig).text()).toBe(signing);
  expect(await Bun.file(join(state, "states.json")).json()).toStrictEqual([
    [0, "claude", "unset"],
    [0, "openrouter", "unset"],
    [0, "openrouter", "unset"],
    [0, "claude", "unset"],
    [0, "openrouter", "unset"],
    [0, "openrouter", "unset"],
    [0, "codex", "unset"],
    [2, "codex", "unset"],
    [0, "codex", "unset"],
  ]);
}, 60_000);
