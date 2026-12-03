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
import { applyUpsert } from "../memory/attention-state";
import {
  appendAttentionMatter,
  readAttentionMatters,
} from "../memory/attention-store";
import { NO_DELETIONS } from "../memory/deletions";
import { dayStart } from "../memory/zones";
import { AttentionUpsert } from "../records/attention";
import { Correction } from "../records/observation";
import {
  canMoveVoiceFolders,
  migrateAttention,
  migrateFolds,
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

test("migrateAttention runs idempotently inside dir without touching OWNER_DATA_DIR", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-mig-attn-"));
  const mem = join(dir, "memory");
  mkdirSync(mem, { recursive: true });
  writeFileSync(
    join(mem, "instructions.jsonl"),
    `${JSON.stringify({
      at: "2026-11-25T10:00:00.000Z",
      effect: "what-to-ask",
      id: "ins_aaaaaaaaaaaa",
      said: "Skip routine updates",
      schemaVersion: 1,
      scope: "all",
      text: "Do not ask about routine updates",
    })}\n`
  );
  const now = new Date("2026-12-02T12:00:00.000Z");
  const first = await migrateAttention(dir, now);
  expect(first).toEqual({
    instructionsMigrated: 1,
    mattersRestored: 0,
    mattersSeeded: 0,
  });
  const second = await migrateAttention(dir, now);
  expect(second).toBeNull();
  rmSync(dir, { force: true, recursive: true });
});

test("migrateFolds applies the approved plan once: a group still open folds, one gone does nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-mig-fold-"));
  mkdirSync(join(dir, "memory"), { recursive: true });
  mkdirSync(join(dir, "docs"), { recursive: true });
  const file = join(dir, "memory", "attention-matters.jsonl");
  const [a, b, c, e] = [1, 2, 3, 4].map((n) => {
    const r = applyUpsert(
      undefined,
      AttentionUpsert.parse({
        evidence: "strong",
        goal: `Service ${n} is paid`,
        impact: "low",
        matterKey: `service-${n}`,
        sources: [
          { at: `2026-12-0${n}T08:00:00Z`, sourceRef: `msg:mail|m${n}` },
        ],
        steps: [{ kind: "to_do", ref: `obs_00000000000${n}` }],
        title: `Pay service ${n}`,
      }),
      { at: `2026-12-0${n}T09:00:00Z`, policyHash: "abcdef0123456789" }
    );
    if (!r.ok) {
      throw new Error("expected a matter");
    }
    appendAttentionMatter(r.matter, file);
    return r.matter;
  });
  const madeBy = { engine: "claude", model: "m", prompt: "p", run: "r" };
  writeFileSync(
    join(dir, "docs", "matter-folds-2026-12-03.json"),
    JSON.stringify({
      groups: [
        {
          goal: "The card works",
          matters: [a?.id, b?.id],
          title: "Fix the card",
        },
        { goal: "g", matters: [c?.id, "matter_000000000000"], title: "t" },
        // A matter in an earlier group, repeated, or gone folds no further: c and e still fold.
        { goal: "g", matters: [a?.id, c?.id, c?.id, e?.id], title: "t2" },
      ],
      madeBy,
    })
  );
  const now = new Date("2026-12-04T09:00:00.000Z");
  expect(await migrateFolds(dir, now)).toEqual({
    folded: 2,
    groups: 2,
    planned: 3,
  });
  expect(await migrateFolds(dir, now)).toBeNull();
  expect(
    readAttentionMatters(NO_DELETIONS, undefined, file).map((m) => m.id)
  ).toEqual([a?.id ?? "", c?.id ?? ""]);
  rmSync(dir, { force: true, recursive: true });
});
