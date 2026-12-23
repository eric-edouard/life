import { expect, test as it, onTestFinished, spyOn } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { dataGitOut } from "../../core/git";
import { Settings } from "../../core/settings";
import { readOwnerEntry } from "../../memory/identity/read-truth";
import { commitMemory } from "../../memory/store/commit-memory";
import { readDataHead } from "../backups/export";
import { shouldStartVoiceOnRefreshOf } from "../commands/voice-command";
import { init, initialChangesOf } from "./init";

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

it("init, commitMemory, and readDataHead ignore hostile git env/config/hooks and preserve remote refusal", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-hermetic-data-git-"));
  const saved: Record<string, string | undefined> = {};
  const setEnv = (overrides: Record<string, string>) => {
    for (const [key, value] of Object.entries(overrides)) {
      if (!(key in saved)) {
        saved[key] = process.env[key];
      }
      process.env[key] = value;
    }
  };
  onTestFinished((): void => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) {
        Reflect.deleteProperty(process.env, key);
      } else {
        process.env[key] = value;
      }
    }
    rmSync(root, { force: true, recursive: true });
  });

  const data = join(root, "data");
  const decoy = join(root, "decoy");
  const hooks = join(root, "hooks");
  mkdirSync(decoy, { recursive: true });
  mkdirSync(hooks, { recursive: true });
  const hookFile = join(hooks, "pre-commit");
  writeFileSync(hookFile, "#!/bin/sh\necho 'hostile hook ran' >&2\nexit 1\n");
  chmodSync(hookFile, 0o755);
  const hostileConfig = join(root, ".gitconfig");
  writeFileSync(
    hostileConfig,
    `[commit]\n\tgpgSign = true\n[gpg]\n\tformat = ssh\n[user]\n\tsigningKey = /nonexistent/key\n[core]\n\thooksPath = ${hooks}\n`
  );

  // Decoy repo has no remote and a distinct HEAD; hostile GIT_DIR must never redirect data-repo calls into it.
  dataGitOut(decoy, ["init", "-q"]);
  dataGitOut(decoy, ["config", "user.name", "Decoy"]);
  dataGitOut(decoy, ["config", "user.email", "decoy@localhost"]);
  writeFileSync(join(decoy, "decoy.txt"), "decoy");
  dataGitOut(decoy, ["add", "-A"]);
  dataGitOut(decoy, ["commit", "-qm", "decoy commit"]);
  const decoyHead = dataGitOut(decoy, ["rev-parse", "HEAD"]);

  setEnv({
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_GLOBAL: hostileConfig,
    GIT_CONFIG_KEY_0: "commit.gpgsign",
    GIT_CONFIG_KEY_1: "core.hooksPath",
    GIT_CONFIG_VALUE_0: "true",
    GIT_CONFIG_VALUE_1: hooks,
    GIT_DIR: join(decoy, ".git"),
    GIT_INDEX_FILE: join(decoy, ".git", "index"),
    GIT_WORK_TREE: decoy,
  });

  await init(
    { email: ["ada@example.test"], name: "Ada Example", phone: [] },
    data
  );
  const firstHead = await readDataHead(data);
  expect(firstHead).toBeTruthy();
  expect(firstHead).not.toBe(decoyHead);

  writeFileSync(join(data, "memory", "entry.jsonl"), '{"ok":true}\n');
  expect(await commitMemory(["memory"], "Hermetic memory save", data)).toBe(
    true
  );
  const secondHead = await readDataHead(data);
  expect(secondHead).toBeTruthy();
  expect(secondHead).not.toBe(firstHead);
  expect(secondHead).not.toBe(decoyHead);
  expect(dataGitOut(decoy, ["rev-parse", "HEAD"])).toBe(decoyHead);

  // Adding a remote to the real data repo MUST still be refused even while GIT_DIR points to the remote-less decoy.
  dataGitOut(data, [
    "remote",
    "add",
    "origin",
    "https://example.test/data.git",
  ]);
  writeFileSync(join(data, "memory", "entry.jsonl"), '{"ok":false}\n');
  await expect(
    commitMemory(["memory"], "Should refuse remote", data)
  ).rejects.toThrow("never pushed");
});

it("init --never-sleep persists explicit true or false, preserves absent-means-on when omitted, and rejects bogus values", async () => {
  expect(
    initialChangesOf("claude", { sources: [] }, "English", false)
  ).toContainEqual({ key: "host.neverSleep", value: false });
  expect(
    initialChangesOf("claude", { sources: [] }, "English", true)
  ).toContainEqual({ key: "host.neverSleep", value: true });
  expect(
    initialChangesOf("claude", { sources: [] }, "English").some(
      (c) => c.key === "host.neverSleep"
    )
  ).toBe(false);

  const runInitCase = async (extraArgs: string[]): Promise<unknown> => {
    const dir = mkdtempSync(join(tmpdir(), "life-init-power-"));
    onTestFinished((): void => rmSync(dir, { force: true, recursive: true }));
    const state = join(dir, "state");
    const env = {
      ...process.env,
      HOME: dir,
      LIFE_MACHINE_DIR: join(dir, "machine"),
      LIFE_OWNER_DATA_DIR: join(dir, "data"),
      LIFE_STATE_DIR: state,
      NODE_ENV: "",
    };
    const res = Bun.spawnSync(
      [
        "bun",
        "-e",
        `
      import { runCli } from "./cli.ts";
      import { isNeverSleepWanted } from "./platform/never-sleep.ts";
      const code = await runCli(JSON.parse(process.argv[1]));
      const settingsFile = Bun.file(process.env.LIFE_STATE_DIR + "/settings.json");
      const raw = (await settingsFile.exists()) ? await settingsFile.json() : null;
      await Bun.write(process.env.LIFE_STATE_DIR + "/out.json", JSON.stringify({ code, host: raw?.host ?? null, wanted: isNeverSleepWanted() }));
    `,
        JSON.stringify([
          "init",
          "--name",
          "Sam Example",
          "--engine",
          "claude",
          ...extraArgs,
        ]),
      ],
      { cwd: join(import.meta.dir, ".."), env }
    );
    expect(res.exitCode, res.stderr.toString()).toBe(0);
    const out: unknown = await Bun.file(join(state, "out.json")).json();
    return out;
  };

  expect(await runInitCase(["--never-sleep", "false"])).toMatchObject({
    code: 0,
    host: { neverSleep: false },
    wanted: false,
  });
  expect(await runInitCase(["--never-sleep", "true"])).toMatchObject({
    code: 0,
    host: { neverSleep: true },
    wanted: true,
  });
  // Existing-style init without --never-sleep keeps absent-means-on behavior.
  expect(await runInitCase([])).toMatchObject({
    code: 0,
    wanted: true,
  });
  expect(await runInitCase(["--never-sleep", "maybe"])).toMatchObject({
    code: 2,
  });
}, 60_000);

it("D6 capable-Mac init seeds local voice without writing inferred languages to truth/people.yaml, and voice --refresh auto-starts it", async () => {
  const capableChanges = initialChangesOf(
    "claude",
    { sources: [] },
    "English",
    true,
    { capableLocalVoice: true }
  );
  expect(capableChanges).toContainEqual({
    key: "voice.transcriber",
    value: "local",
  });
  const capableSourcesValue = capableChanges.find(
    (c) => c.key === "sources"
  )?.value;
  expect(
    Array.isArray(capableSourcesValue) ? capableSourcesValue : undefined
  ).toContain("voice");

  // Incapable Macs and Windows do NOT seed voice or voice.transcriber.
  const incapableChanges = initialChangesOf(
    "claude",
    { sources: [] },
    "English",
    true,
    { capableLocalVoice: false }
  );
  expect(incapableChanges.some((c) => c.key === "voice.transcriber")).toBe(
    false
  );
  const incapableSourcesValue = incapableChanges.find(
    (c) => c.key === "sources"
  )?.value;
  expect(
    Array.isArray(incapableSourcesValue) ? incapableSourcesValue : undefined
  ).not.toContain("voice");

  // `init` never writes inferred `languages` to `truth/people.yaml`.
  const dir = mkdtempSync(join(tmpdir(), "life-init-truth-langs-"));
  onTestFinished((): void => rmSync(dir, { force: true, recursive: true }));
  const data = join(dir, "data");
  await init({ email: [], name: "Taylor Example", phone: [] }, data);
  const me = readOwnerEntry(data);
  expect(me?.name).toBe("Taylor Example");
  expect(me?.languages).toBeUndefined();

  // `voice start --refresh` auto-starts local voice on a capable Mac once seeded, and stays inert otherwise.
  const localVoiceSettings = Settings.parse({
    sources: ["voice"],
    voice: { transcriber: "local" },
  });
  expect(
    shouldStartVoiceOnRefreshOf(localVoiceSettings, true, false, false)
  ).toBe(true);
  expect(
    shouldStartVoiceOnRefreshOf(localVoiceSettings, false, false, false)
  ).toBe(false);
  expect(
    shouldStartVoiceOnRefreshOf(localVoiceSettings, true, true, false)
  ).toBe(false);
  expect(
    shouldStartVoiceOnRefreshOf(
      { sources: [], voice: { transcriber: "local" } },
      true,
      false,
      false
    )
  ).toBe(false);
  expect(
    shouldStartVoiceOnRefreshOf(
      { sources: ["voice"], voice: { transcriber: "mai" } },
      true,
      false,
      false
    )
  ).toBe(false);
  expect(shouldStartVoiceOnRefreshOf({ sources: [] }, false, false, true)).toBe(
    true
  );
});

it("init removes the half-made folder of a killed init, never one still running or one that isn't its own", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-init-leftover-"));
  onTestFinished((): void => rmSync(root, { force: true, recursive: true }));
  const data = join(root, "Life");
  // A process that has ended, and one that runs as long as the test.
  const ended = Bun.spawn([process.execPath, "-e", ""]);
  await ended.exited;
  const running = Bun.spawn([process.execPath, "-e", "await Bun.sleep(60000)"]);
  onTestFinished((): void => running.kill());
  const folderOf = (name: string, entry = "truth") => {
    mkdirSync(join(root, name, entry), { recursive: true });
    return join(root, name);
  };
  const killed = folderOf(`Life.new-${ended.pid}`);
  const kept = [
    folderOf(`Life.new-${running.pid}`),
    folderOf(`Life.new-${ended.pid}-copy`),
    folderOf(`Other.new-${ended.pid}`),
  ];
  await init({ email: [], name: "Taylor Example", phone: [] }, data);
  expect(existsSync(killed)).toBe(false);
  expect(kept.filter((path) => !existsSync(path))).toEqual([]);

  // The name of a leftover, holding something `init` never writes.
  const his = folderOf(`Second.new-${ended.pid}`, "photos");
  await init(
    { email: [], name: "Taylor Example", phone: [] },
    join(root, "Second")
  );
  expect(existsSync(his)).toBe(true);
});

it("init into a folder whose parent isn't there yet says nothing about leftovers", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-init-no-parent-"));
  onTestFinished((): void => rmSync(root, { force: true, recursive: true }));
  const said = spyOn(console, "error").mockImplementation(() => {});
  onTestFinished((): void => said.mockRestore());
  const data = join(root, "not-yet", "Life");
  await init({ email: [], name: "Taylor Example", phone: [] }, data);
  expect(existsSync(data)).toBe(true);
  expect(said).not.toHaveBeenCalled();
});
