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
import { APP_FOLDERS } from "../core/platform";
import { Correction } from "../records/observation";
import {
  attentionLineOf,
  canMoveVoiceFolders,
  migrateSettings,
  migrateVoiceDisk,
  settingsOf,
} from "./migrate";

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

test("the corrections step: his I don't care on a name becomes that name's question dismissed, line for line; every other line stays byte for byte, a note quoting the old kind included", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(dir, "memory"));
  const path = join(dir, "memory", "corrections.jsonl");
  const other =
    '{"at":"2026-11-15T09:00:00.000Z","kind":"wrong","note":"not-worth-naming","observations":["obs_000000000001"],"schemaVersion":1}';
  const uncared = JSON.stringify({
    at: "2026-11-15T09:00:00.000Z",
    kind: "not-worth-naming",
    nameOrHandle: "Kit",
    schemaVersion: 1,
  });
  writeFileSync(path, `${other}\n${uncared}\n${other}\n`);
  await migrateSettings(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  const lines = readFileSync(path, "utf8").split("\n");
  expect(lines).toHaveLength(4);
  expect(lines[0]).toBe(other);
  expect(lines[2]).toBe(other);
  expect(Correction.parse(JSON.parse(lines[1] ?? ""))).toEqual({
    at: "2026-11-15T09:00:00.000Z",
    kind: "check-dismissed",
    ref: "name:kit",
    schemaVersion: 1,
  });
  // Run again, nothing changes.
  const before = readFileSync(path, "utf8");
  await migrateSettings(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  expect(readFileSync(path, "utf8")).toBe(before);
});

test("the attention step: a step of kind fact becomes news, a held probably_done ending_unconfirmed, line for line; the rest byte for byte", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(dir, "memory"));
  const path = join(dir, "memory", "attention-matters.jsonl");
  const open =
    '{"id":"matter_000000000001","state":"open","steps":[{"kind":"to_do"}],"title":"fact"}';
  const news =
    '{"id":"matter_000000000002","state":"probably_done","steps":[{"ending":"probably_done","kind":"fact"},{"kind":"episode"}]}';
  writeFileSync(path, `${open}\n${news}\n`);
  await migrateSettings(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  expect(readFileSync(path, "utf8")).toBe(
    `${open}\n{"id":"matter_000000000002","state":"ending_unconfirmed","steps":[{"ending":"ending_unconfirmed","kind":"news"},{"kind":"episode"}]}\n`
  );
  expect(attentionLineOf(open)).toBe(open);
  expect(attentionLineOf(attentionLineOf(news))).toBe(attentionLineOf(news));
});

test("the draft files step: a card's one stamped file becomes its files, a batch's too; a recent message's file and every other line stay byte for byte", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-migrate-data-"));
  mkdirSync(join(dir, "memory"));
  const path = join(dir, "memory", "decisions.jsonl");
  const stamp = {
    mime: "application/pdf",
    name: "quote.pdf",
    path: "/tmp/quote.pdf",
    sha256: "0".repeat(64),
    size: 52_000,
  };
  const recent = [
    { at: "2026-11-15T09:00:00.000Z", file: { kind: "pdf", name: "a.pdf" } },
  ];
  const textOnly = JSON.stringify({
    draft: { recent, text: "Hi", to: "Kit" },
    id: "dec_000000000001",
    kind: "asked",
  });
  const sent = '{"eventId":"$e","id":"dec_000000000001","kind":"sent"}';
  const one = JSON.stringify({
    draft: { file: stamp, recent, text: "Here", to: "Kit" },
    id: "dec_000000000002",
    kind: "asked",
  });
  const batch = JSON.stringify({
    drafts: [
      { file: stamp, to: "Kit" },
      { text: "Hi", to: "Ana" },
    ],
    id: "dec_000000000003",
    kind: "asked",
  });
  writeFileSync(path, `${textOnly}\n${one}\n${sent}\n${batch}\n`);
  await migrateSettings(mkdtempSync(join(tmpdir(), "life-migrate-")), dir);
  const lines = readFileSync(path, "utf8").split("\n");
  expect(lines).toHaveLength(5);
  expect([lines[0], lines[2]]).toEqual([textOnly, sent]);
  expect(JSON.parse(lines[1] ?? "")).toEqual({
    draft: { files: [stamp], recent, text: "Here", to: "Kit" },
    id: "dec_000000000002",
    kind: "asked",
  });
  expect(JSON.parse(lines[3] ?? "").drafts).toEqual([
    { files: [stamp], to: "Kit" },
    { text: "Hi", to: "Ana" },
  ]);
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

  const stopped: [string, boolean | undefined][] = [];
  const moved = await migrateVoiceDisk({
    appData,
    canMoveFolders: true,
    isHostRunning: () => Promise.resolve(false),
    machineDir,
    state,
    stopJob: (name, o) => {
      stopped.push([name, o?.keepPlist]);
      return Promise.resolve();
    },
  });
  expect(moved).toEqual({
    quiet: true,
    serverEnv: true,
    voice: true,
    watch: true,
  });
  // Every launchd job is booted out with keepPlist: true so `life voice start --refresh` still sees and restarts them.
  expect(stopped).toEqual([
    ["voice-server", true],
    ["voice-quiet", true],
    ["voice-identity", true],
    ["voice-embedder", true],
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
      canMoveFolders: true,
      isHostRunning: () => Promise.resolve(false),
      machineDir,
      state,
    })
  ).toBeNull();
  rmSync(root, { force: true, recursive: true });
});

test("canMoveVoiceFolders is true only for an installed app (no .git) on his own Life, never a checkout or a copy/demo", () => {
  const root = mkdtempSync(join(tmpdir(), "life-migrate-guard-"));
  const appCode = join(root, "app-resources");
  const checkoutCode = join(root, "checkout");
  const copyData = join(root, "copy-data");
  mkdirSync(appCode, { recursive: true });
  mkdirSync(join(checkoutCode, ".git"), { recursive: true });
  mkdirSync(copyData, { recursive: true });

  expect(canMoveVoiceFolders(APP_FOLDERS.data, appCode)).toBe(true);
  expect(canMoveVoiceFolders(copyData, appCode)).toBe(false);
  expect(canMoveVoiceFolders(APP_FOLDERS.data, checkoutCode)).toBe(false);
  expect(canMoveVoiceFolders(copyData, checkoutCode)).toBe(false);
  rmSync(root, { force: true, recursive: true });
});

test("the voice disk step refuses when LifelogHost runs or when both old and new paths exist, and skips folders when not allowed", async () => {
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
      canMoveFolders: true,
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

  // Dev checkout or copy/demo never moves live folders or stops jobs.
  expect(
    await migrateVoiceDisk({
      appData,
      canMoveFolders: false,
      isHostRunning: () => Promise.resolve(false),
      machineDir,
      state,
      stopJob: () => {
        stopped += 1;
        return Promise.resolve();
      },
    })
  ).toBeNull();
  expect(stopped).toBe(0);
  expect(existsSync(join(appData, "lifelog"))).toBe(true);

  // Conflict: both old and new exist -> refuse, touch nothing.
  mkdirSync(join(machineDir, "voice"), { recursive: true });
  await expect(
    migrateVoiceDisk({
      appData,
      canMoveFolders: true,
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
