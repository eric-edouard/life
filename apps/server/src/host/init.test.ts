import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../core/proc";
import { LOCK_NAME } from "../memory/memory-lock";
import { integrity, loadTruth } from "../memory/read-truth";
import { ownerIn } from "../records/truth";
import { voiceServer } from "../sources/store-fixtures";
import { engineSettingsOf, init } from "./init";

test("init makes a new owner's data that validates, commits it, and never runs twice", async () => {
  const data = join(mkdtempSync(join(tmpdir(), "life-init-")), "data");
  await init({ email: ["sam@example.com"], name: "Sam Doe", phone: [] }, data);
  const truth = await loadTruth(data);
  expect(integrity(truth)).toEqual([]);
  expect(ownerIn(truth.people).handles.email).toEqual(["sam@example.com"]);
  expect(truth.me.about).toBe("Sam Doe.");
  expect(git(data, ["log", "--format=%s"]).stdout.toString().trim()).toBe(
    "Life: start"
  );
  // A new memory has nothing to migrate: its one-time steps are ticked as memory/ is made, so no other start races one.
  expect(
    readFileSync(join(data, "memory", "migrations.jsonl"), "utf8")
  ).toContain('"name":"voice-source-2026-12"');
  // What only runs stays out of the commit, even when another process takes memory's lock beside it.
  writeFileSync(join(data, LOCK_NAME), String(process.pid));
  git(data, ["add", "-A"]);
  expect(git(data, ["ls-files"]).stdout.toString()).not.toContain(LOCK_NAME);
  expect(readFileSync(join(data, ".gitignore"), "utf8")).toContain(LOCK_NAME);
  expect(
    init({ email: [], name: "Someone Else", phone: [] }, data)
  ).rejects.toThrow("is not empty");
}, 20_000); // eight git runs: seconds on Windows, where a process starts slowly

test("init seeds where he is by the phone's zone first", async () => {
  const data = join(mkdtempSync(join(tmpdir(), "life-init-zone-")), "data");
  const server = voiceServer({
    "/status": () => ({ phoneHeartbeat: { timeZone: "Asia/Jakarta" } }),
  });
  try {
    await init({ email: [], name: "Sam Doe", phone: [] }, data);
  } finally {
    server.close();
  }
  const [line] = readFileSync(join(data, "memory", "zones.jsonl"), "utf8")
    .trim()
    .split("\n");
  expect(JSON.parse(line ?? "{}").tz).toBe("Asia/Jakarta");
}, 20_000);

test("each engine choice is its own settings: memory on Claude, on OpenRouter, or OpenRouter with the desk on Claude", () => {
  expect(engineSettingsOf("claude")).toEqual({
    desk: { defaultRuntime: "claude", runtimes: {} },
    engine: "claude",
  });
  expect(engineSettingsOf("openrouter")).toEqual({
    desk: { defaultRuntime: "pi", runtimes: {} },
    engine: "openrouter",
  });
  expect(engineSettingsOf("both")).toEqual({
    desk: { defaultRuntime: "claude", runtimes: {} },
    engine: "openrouter",
  });
  // A desk already set keeps its model overrides.
  expect(
    engineSettingsOf("openrouter", {
      runtimes: { claude: { model: "sonnet" } },
    })
  ).toEqual({
    desk: { defaultRuntime: "pi", runtimes: { claude: { model: "sonnet" } } },
    engine: "openrouter",
  });
});

test("life ai sets the engine and the desk's runtime by the one mapping; life engine leaves the desk alone", () => {
  const install = mkdtempSync(join(tmpdir(), "life-engine-"));
  const state = join(install, "state");
  const run = (args: string[]) =>
    Bun.spawnSync(
      ["bun", join(import.meta.dir, "../desk/life-entry.ts"), ...args],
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
    const { desk, engine } = JSON.parse(
      readFileSync(join(state, "settings.json"), "utf8")
    );
    return { engine, runtime: desk?.defaultRuntime };
  };
  expect(run(["init", "--name", "Ada Example", "--engine", "claude"])).toBe(0);
  expect(run(["ai", "openrouter"])).toBe(0);
  expect(saved()).toEqual({ engine: "openrouter", runtime: "pi" });
  expect(run(["ai", "both"])).toBe(0);
  expect(saved()).toEqual({ engine: "openrouter", runtime: "claude" });
  expect(run(["engine", "claude"])).toBe(0);
  expect(saved()).toEqual({ engine: "claude", runtime: "claude" });
  expect(run(["ai", "openrouter"])).toBe(0);
  expect(run(["engine", "openrouter"])).toBe(0);
  expect(saved()).toEqual({ engine: "openrouter", runtime: "pi" });
  expect(run(["engine", "codex"])).toBe(0);
  expect(saved()).toEqual({ engine: "codex", runtime: "pi" });
  expect(run(["engine", "both"])).toBe(2);
  expect(run(["ai", "codex"])).toBe(2);
}, 60_000);
