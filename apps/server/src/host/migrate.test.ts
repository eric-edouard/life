import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dayStart } from "../memory/zones";
import { Correction } from "../records/observation";
import { migrateSettings, migrateVoiceDisk, settingsOf } from "./migrate";

test("the settings step drops `agents` and keeps the rest; a file without it is left as it is", async () => {
  const without = { sources: ["git"] };
  expect(settingsOf(without)).toBe(without);
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  const path = join(state, "settings.json");
  writeFileSync(
    path,
    JSON.stringify({ agents: { Comet: { wake: ["comet"] } }, ...without })
  );
  await migrateSettings(state);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(without);
});

test("a helper starting after the step leaves a later change of the settings as it is", async () => {
  const state = mkdtempSync(join(tmpdir(), "life-migrate-"));
  const path = join(state, "settings.json");
  writeFileSync(
    path,
    JSON.stringify({ agents: {}, memoryLanguage: "English" })
  );
  await migrateSettings(state);
  writeFileSync(path, JSON.stringify({ memoryLanguage: "French" }));
  await migrateSettings(state);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
    memoryLanguage: "French",
  });
  expect(existsSync(`${path}.migrate.lock`)).toBe(false);
});

test("the settings step drops notifications but keeps the historical GitHub read scope", () => {
  expect(
    settingsOf({
      githubRepos: ["acme/app"],
      notifications: {},
      sources: ["git"],
    })
  ).toEqual({ githubRepos: ["acme/app"], sources: ["git"] });
});

test("the settings step folds `lifelog.url` into `voice.url` and drops `lifelog`, keeping existing voice fields", () => {
  expect(
    settingsOf({
      lifelog: { url: "https://voice.example.test" },
      sources: ["voice", "git"],
      voice: { backups: true, speakers: false },
    })
  ).toEqual({
    sources: ["voice", "git"],
    voice: {
      backups: true,
      speakers: false,
      url: "https://voice.example.test",
    },
  });
  // Existing voice.url wins over legacy lifelog.url.
  expect(
    settingsOf({
      lifelog: { url: "https://old.example.test" },
      voice: { url: "https://new.example.test" },
    })
  ).toEqual({
    voice: { url: "https://new.example.test" },
  });
  const done = { sources: ["voice", "git"], voice: { backups: true } };
  expect(settingsOf(done)).toBe(done);
});

test("the corrections step: a Not now becomes Later on its card's ref, line for line; every other line stays byte for byte", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(dir, "memory"));
  const path = join(dir, "memory", "corrections.jsonl");
  const other =
    '{"at":"2026-11-15T09:00:00.000Z","kind":"wrong","observations":["obs_000000000001"],"schemaVersion":1}';
  const notNow = JSON.stringify({
    at: "2026-11-15T09:00:00.000Z",
    kind: "your-move-not-now",
    matter: "matter_000000000007",
    schemaVersion: 1,
    steps: ["obs_000000000002", "obs_000000000003"],
    until: "2026-11-18",
  });
  writeFileSync(path, `${other}\n${notNow}\n${other}\n`);
  await migrateSettings(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  const lines = readFileSync(path, "utf8").split("\n");
  expect(lines).toHaveLength(4);
  expect(lines[0]).toBe(other);
  expect(lines[2]).toBe(other);
  const moved = Correction.parse(JSON.parse(lines[1] ?? ""));
  expect(moved).toMatchObject({
    kind: "deferred",
    ref: "move:matter_000000000007",
  });
  expect(Date.parse((moved as { until: string }).until)).toBe(
    dayStart("2026-11-18").getTime()
  );
  // Run again, nothing changes.
  const before = readFileSync(path, "utf8");
  await migrateSettings(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  expect(readFileSync(path, "utf8")).toBe(before);
});

test("the voice disk step stops voice jobs, atomically moves lifelog folders and watch sqlite, rewrites server.env as 0600, and is idempotent", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-migrate-disk-"));
  const appData = join(root, "AppSupport");
  const machineDir = join(appData, "Life");
  const state = join(machineDir, "state");
  const oldVoice = join(appData, "lifelog");
  const oldQuiet = join(appData, "lifelog-quiet");
  mkdirSync(join(oldVoice, "audio"), { recursive: true });
  mkdirSync(oldQuiet, { recursive: true });
  mkdirSync(join(state, "watch"), { recursive: true });
  writeFileSync(join(oldVoice, "audio", "clip.opus"), "audio-bytes");
  writeFileSync(
    join(oldVoice, "server.env"),
    `CUSTOM_PATH=${oldVoice}/extra\nKEEP=1\n`,
    { mode: 0o600 }
  );
  writeFileSync(join(oldQuiet, "secrets.json"), '{"deviceToken":"t"}', {
    mode: 0o600,
  });
  writeFileSync(join(state, "watch", "lifelog.sqlite"), "db");
  writeFileSync(join(state, "watch", "lifelog.sqlite-wal"), "wal");

  const stopped: string[] = [];
  const moved = await migrateVoiceDisk({
    appData,
    isCheckoutOwn: false,
    isHostRunning: () => Promise.resolve(false),
    machineDir,
    state,
    stopJob: (name) => {
      stopped.push(name);
      return Promise.resolve();
    },
  });
  expect(moved).toEqual({
    quiet: true,
    serverEnv: true,
    voice: true,
    watch: true,
  });
  expect(stopped).toEqual([
    "voice-server",
    "voice-quiet",
    "voice-identity",
    "voice-embedder",
  ]);
  expect(existsSync(oldVoice)).toBe(false);
  expect(existsSync(oldQuiet)).toBe(false);
  expect(existsSync(join(state, "watch", "lifelog.sqlite"))).toBe(false);
  expect(
    readFileSync(join(machineDir, "voice", "audio", "clip.opus"), "utf8")
  ).toBe("audio-bytes");
  const envPath = join(machineDir, "voice", "server.env");
  expect(readFileSync(envPath, "utf8")).toBe(
    `CUSTOM_PATH=${join(machineDir, "voice")}/extra\nKEEP=1\n`
  );
  // biome-ignore lint/suspicious/noBitwiseOperators: POSIX mode bits
  expect(statSync(envPath).mode & 0o777).toBe(0o600);
  expect(
    readFileSync(join(machineDir, "voice-quiet", "secrets.json"), "utf8")
  ).toBe('{"deviceToken":"t"}');
  expect(readFileSync(join(state, "watch", "voice.sqlite"), "utf8")).toBe("db");
  expect(readFileSync(join(state, "watch", "voice.sqlite-wal"), "utf8")).toBe(
    "wal"
  );
  // Second run finds nothing old left to move.
  expect(
    await migrateVoiceDisk({
      appData,
      isCheckoutOwn: false,
      isHostRunning: () => Promise.resolve(false),
      machineDir,
      state,
    })
  ).toBeNull();
  rmSync(root, { force: true, recursive: true });
});

test("the voice disk step refuses when LifelogHost runs or when both old and new paths exist, and skips folders from a dev checkout", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-migrate-refuse-"));
  const appData = join(root, "AppSupport");
  const machineDir = join(appData, "Life");
  const state = join(machineDir, "state");
  mkdirSync(join(appData, "lifelog"), { recursive: true });
  mkdirSync(state, { recursive: true });

  // Running LifelogHost stops the move before stopping jobs or renaming.
  let stopped = 0;
  await expect(
    migrateVoiceDisk({
      appData,
      isCheckoutOwn: false,
      isHostRunning: () => Promise.resolve(true),
      machineDir,
      state,
      stopJob: () => {
        stopped += 1;
        return Promise.resolve();
      },
    })
  ).rejects.toThrow("LifelogHost is still running");
  expect(stopped).toBe(0);
  expect(existsSync(join(appData, "lifelog"))).toBe(true);

  // Dev checkout never moves the live folders.
  expect(
    await migrateVoiceDisk({
      appData,
      isCheckoutOwn: true,
      isHostRunning: () => Promise.resolve(false),
      machineDir,
      state,
    })
  ).toBeNull();
  expect(existsSync(join(appData, "lifelog"))).toBe(true);

  // Conflict: both old and new exist -> refuse, touch nothing.
  mkdirSync(join(machineDir, "voice"), { recursive: true });
  await expect(
    migrateVoiceDisk({
      appData,
      isCheckoutOwn: false,
      isHostRunning: () => Promise.resolve(false),
      machineDir,
      state,
      stopJob: () => {
        stopped += 1;
        return Promise.resolve();
      },
    })
  ).rejects.toThrow("both old and new voice paths exist");
  expect(stopped).toBe(0);
  rmSync(root, { force: true, recursive: true });
});
