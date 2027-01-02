import { afterAll, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { STORE_VERSION } from "../../agent-service-reads/agent-service-shape";
import { HOUR } from "../../core/clock";
import * as files from "../../core/files";
import { writeJson } from "../../core/files";
import { rowsOf } from "../../core/jsonl";
import { releasePath, takeOwned } from "../../core/lock";
import * as logs from "../../core/log";
import { LIFE_STATE_DIR } from "../../core/paths";
import { HOME, WINDOWS } from "../../core/platform";
import { RESTIC_INCOMPLETE_ERROR } from "../../core/restic";
import { SECRETS, writeSecret } from "../../core/secret";
import { setSettings, settings } from "../../core/settings";
import { OwnerChange } from "../../records/owner-change";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { readBackup } from "../health/backup-status";
import { OWNER_CHANGES } from "../health/owner-changes";
import {
  isBackupKeyUnsaved,
  isRecoveryKeyUnconfirmed,
  KEY_UNSAVED,
  readBackupTarget,
  UNTIL_PAIRED,
} from "../platform/backup-target";
import {
  BACKUP_LOCK,
  BACKUP_STAGING,
  backup,
  backupLine,
  backupSettingsOf,
  cloudFoldersOf,
  isBackupReady,
  isLocalRepository,
  makeKeyForEncryptedMac,
  passwordOf,
  readRecoveryKey,
  readUnsavedKey,
  recoveryKeyForNewInstall,
  saidKeySaved,
  startBackup,
} from "./backup";
import { readOrCreateHostId } from "./move-lease";

afterAll(() => setSystemTime());

/** The backup key as `backup start` prints it: one word, long enough to be minted. */
const PRINTED_KEY = /^\S{40,}$/u;
/** What a folder has free, as the Finder writes it. */
const FREE_SPACE = /^\d+(?:\.\d)? (?:GB|TB)$/u;

test("the backup line is flagged when the last run went wrong or the last snapshot is over 48 h old", (): void => {
  const okAt = "2026-10-15T03:00:00.000Z";
  const s = { bytes: 5_500_000_000, okAt, snapshot: "abcd1234" };
  const hours = (h: number) => new Date(Date.parse(okAt) + h * HOUR);
  expect(backupLine(hours(20), s)).toEndWith(", 5.5 GB");
  expect(backupLine(hours(49), s)).toEndWith(" · OVER 48 H OLD");
  expect(backupLine(hours(1), { ...s, error: "cp: no cursor" })).toEndWith(
    ", 5.5 GB · cp: no cursor"
  );
  expect(
    backupLine(hours(1), {
      ...s,
      projectFilesLeftOut: ["state/projects/bakery-page/app.sock"],
    })
  ).toEndWith(
    ", 5.5 GB · project files left out: state/projects/bakery-page/app.sock"
  );
  expect(backupLine(hours(1), { error: "restic backup: no repository" })).toBe(
    "Last backup: none · restic backup: no repository · OVER 48 H OLD"
  );
});

test("the cloud folders Mac setup offers: iCloud Drive, then each Google Drive's, then each OneDrive's", (): void => {
  const home = mkdtempSync(join(tmpdir(), "life-home-"));
  const mkdir = (path: string): string | undefined =>
    mkdirSync(join(home, path), { recursive: true });
  try {
    expect(cloudFoldersOf(home, { windows: false })).toStrictEqual([]);
    mkdir("Library/CloudStorage/OneDrive-Personal");
    mkdir("Library/CloudStorage/GoogleDrive-ada@example.test/My Drive");
    mkdir("Library/Mobile Documents/com~apple~CloudDocs");
    // Each carries what its volume has free, as the Finder writes it, read here and not by the app.
    const folders = cloudFoldersOf(home, { windows: false });
    expect(folders.map(({ name, path }) => ({ name, path }))).toStrictEqual([
      {
        name: "iCloud Drive",
        path: join(home, "Library/Mobile Documents/com~apple~CloudDocs"),
      },
      {
        name: "Google Drive",
        path: join(
          home,
          "Library/CloudStorage/GoogleDrive-ada@example.test/My Drive"
        ),
      },
      {
        name: "OneDrive",
        path: join(home, "Library/CloudStorage/OneDrive-Personal"),
      },
    ]);
    for (const folder of folders) {
      expect(folder.free).toMatch(FREE_SPACE);
    }
    // What `backup folders` prints, as Life.app's `CloudFolder` decodes it (the made-up home and free space steadied).
    expectWire(
      "life_backup_folders",
      folders.map((f) => ({
        ...f,
        free: "12.3 GB",
        path: f.path.replace(home, "/Users/made-up").replaceAll("\\", "/"),
      }))
    );
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("Windows' cloud folders: each OneDrive its variables name, then Google Drive's My Drive", (): void => {
  const home = "C:\\Users\\ada";
  const exists = (paths: string[]) => (path: string) => paths.includes(path);
  const env = {
    OneDrive: "C:\\Users\\ada\\OneDrive",
    OneDriveCommercial: "C:\\Users\\ada\\OneDrive - Example",
    // The same folder twice: one entry.
    OneDriveConsumer: "C:\\Users\\ada\\OneDrive",
    USERPROFILE: home,
  };
  const both = [
    "C:\\Users\\ada\\OneDrive",
    "C:\\Users\\ada\\OneDrive - Example",
    "G:\\My Drive",
  ];
  expect(
    cloudFoldersOf(home, { env, exists: exists(both), windows: true })
  ).toStrictEqual([
    { name: "OneDrive", path: "C:\\Users\\ada\\OneDrive" },
    { name: "OneDrive", path: "C:\\Users\\ada\\OneDrive - Example" },
    { name: "Google Drive", path: "G:\\My Drive" },
  ]);
  // Nothing mounted, no variable: nothing offered.
  expect(
    cloudFoldersOf(home, { env: {}, exists: () => false, windows: true })
  ).toStrictEqual([]);
  // Google Drive's mirror mode: `My Drive` in his home.
  expect(
    cloudFoldersOf(home, {
      env: {},
      exists: exists([`${home}\\My Drive`]),
      windows: true,
    })
  ).toStrictEqual([{ name: "Google Drive", path: `${home}\\My Drive` }]);
});

test("a new install's backup setting is a repository in the cloud folder, its password Life's own key file", (): void => {
  // No shell command at all: restic reads `SECRETS.backupKey` itself (`--password-file`), on Windows too.
  expect(backupSettingsOf("/cloud/iCloud Drive")).toStrictEqual({
    repository: join("/cloud/iCloud Drive", "Life backup", "restic"),
  });
});

test("restic is told the password by Life's key file for a setting Life made, by the old setting's command", (): void => {
  // An older setting stores a shell command, whose output `sh` prints; one Life makes has none, and restic reads its key
  // file itself (`--password-file`), on Windows too.
  expect(passwordOf({})).toStrictEqual({
    RESTIC_PASSWORD_FILE: SECRETS.backupKey,
  });
  expect(passwordOf({ password: "echo made-up" })).toStrictEqual({
    RESTIC_PASSWORD_COMMAND: "echo made-up",
  });
});

test("a legacy password command supplies a backup target only on Mac", async (): Promise<void> => {
  // The test run's settings name `echo made-up` and `~/made-up-backup`.
  expect(await readBackupTarget()).toStrictEqual(
    WINDOWS
      ? undefined
      : {
          password: "made-up",
          repository: join(HOME, "made-up-backup"),
        }
  );
});

test("a backup setting with no password and no key file is no backup target, never a failure", async (): Promise<void> => {
  const before = settings().backup;
  // A setting Life made: restic reads the key file, and this test run has none.
  setSettings({ backup: { repository: "~/made-up-backup" } });
  try {
    expect(await readBackupTarget()).toBeUndefined();
  } finally {
    setSettings({ backup: before ?? null });
  }
});

test("a setting Life made reads its password from Life's key file, once that file is there", async (): Promise<void> => {
  const before = settings().backup;
  setSettings({ backup: { repository: "~/made-up-backup" } });
  try {
    mkdirSync(dirname(SECRETS.backupKey), { recursive: true });
    writeFileSync(SECRETS.backupKey, " made-up-restic-key\n");
    expect(await readBackupTarget()).toStrictEqual({
      password: "made-up-restic-key",
      repository: join(HOME, "made-up-backup"),
    });
  } finally {
    rmSync(SECRETS.backupKey, { force: true });
    setSettings({ backup: before ?? null });
  }
});

test("backup start: one repository and key, no overwrite of existing backup", (): void => {
  const folder = mkdtempSync(join(tmpdir(), "life-backup-start-"));
  const before = settings().backup;
  setSettings({ backup: null });
  try {
    expect(() => startBackup(join(folder, "missing"))).toThrow(
      "needs a folder"
    );
    const key = startBackup(folder);
    expect(key).toMatch(PRINTED_KEY);
    expect(readFileSync(SECRETS.backupKey, "utf-8").trim()).toBe(key);
    expect(settings().backup?.repository).toBe(
      join(folder, "Life backup", "restic")
    );
    expect(() => startBackup(folder)).toThrow("already");
    // Shown again until he says he saved it, then never: not even its being there is said.
    expect(isBackupKeyUnsaved()).toBe(true);
    expect(readUnsavedKey()).toBe(key);
    saidKeySaved();
    expect(isBackupKeyUnsaved()).toBe(false);
    expect(() => readUnsavedKey()).toThrow("no key is waiting");
  } finally {
    saidKeySaved();
    setSettings({ backup: before ?? null });
    rmSync(folder, { force: true, recursive: true });
  }
});

test("a Mac encrypted from its first launch gets one unconfirmed key, never another or a second mark", (): void => {
  const kept = () =>
    existsSync(SECRETS.backupKey)
      ? readFileSync(SECRETS.backupKey, "utf-8").trim()
      : undefined;
  rmSync(SECRETS.backupKey, { force: true });
  saidKeySaved();
  try {
    makeKeyForEncryptedMac(false);
    expect(kept()).toBeUndefined();
    makeKeyForEncryptedMac(true);
    const key = kept();
    expect(key).toMatch(PRINTED_KEY);
    expect(isRecoveryKeyUnconfirmed()).toBe(true);
    // Once a phone keeps it, a later start says nothing of it again.
    saidKeySaved();
    makeKeyForEncryptedMac(true);
    expect(kept()).toBe(key);
    expect(isRecoveryKeyUnconfirmed()).toBe(false);
  } finally {
    rmSync(SECRETS.backupKey, { force: true });
    saidKeySaved();
  }
});

test("a backup set before Life kept track, or by a restore, never asks him to save its key", (): void => {
  const before = settings().backup;
  writeSecret("backupKey", "made-up-restic-key");
  setSettings({ backup: { repository: join(HOME, "made-up-backup") } });
  try {
    expect(isBackupKeyUnsaved()).toBe(false);
    expect(() => readUnsavedKey()).toThrow("no key is waiting");
  } finally {
    rmSync(SECRETS.backupKey, { force: true });
    setSettings({ backup: before ?? null });
  }
});

const fakeStage = () =>
  Promise.resolve({
    counts: { head: null, lines: {}, rows: {} },
    createdAt: "2026-10-25T12:00:00.000Z",
    files: [],
    format: 1,
    leftOut: {
      codex: "",
      embeddedT3: "",
      env: [],
      keychain: "",
      secrets: "",
    },
    projectFilesLeftOut: [],
    storeVersions: { agentService: STORE_VERSION },
  });

test("staging clears interrupted and partial copies, reuses only a regular manifest and never follows links", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-stage-"));
  const staging = join(root, "staging");
  const outside = join(root, "outside");
  const sentinel = join(outside, "data");
  const link = (to: string, path: string) => symlinkSync(to, path, "junction");
  mkdirSync(outside);
  writeFileSync(sentinel, "keep");
  const manifest = join(outside, "manifest.json");
  writeJson(manifest, { files: [{ path: "untrusted" }] });
  link(outside, staging);
  let mode = "partial";
  const copies: string[] = [];
  const run = () =>
    backup({
      staging,
      exec: async (cmd) => {
        if (cmd[1] === "backup") {
          copies.push(readFileSync(join(staging, "state", "copy"), "utf8"));
          if (mode === "throw") throw new Error("reader failed");
          if (mode.startsWith("swap")) {
            renameSync(staging, join(root, mode));
            link(outside, staging);
          }
        }
        await Promise.resolve();
        return {
          code: cmd[1] === "backup" && mode !== "swap-ok" ? 3 : 0,
          killed: null,
          stderr: "",
          timedOut: false,
          stdout:
            cmd[1] === "backup"
              ? '{"backup_end":"2026-10-25T12:00:05.000Z","snapshot_id":"snap","total_bytes_processed":10}'
              : cmd[1] === "tag"
                ? '{"message_type":"changed","old_snapshot_id":"snap","new_snapshot_id":"verified"}'
                : "",
        };
      },
      stage: async (dir, _archive, previous) => {
        expect(previous).toEqual(
          mode === "throw" || mode === "swap-fail" ? [] : undefined
        );
        expect(readdirSync(dir)).toEqual([]);
        link(outside, join(dir, "data"));
        mkdirSync(join(dir, "state"));
        writeFileSync(join(dir, "state", "copy"), "private");
        writeJson(join(dir, "manifest.json"), { files: [] });
        if (mode === "stage") throw new Error("stage failed");
        return await fakeStage();
      },
    });
  const warn = spyOn(logs, "log");
  try {
    expect(await run()).toMatchObject({
      state: "failed",
      error: RESTIC_INCOMPLETE_ERROR,
    });
    expect(readdirSync(staging)).toEqual(["manifest.json"]);
    mode = "throw";
    await expect(run()).rejects.toThrow("reader failed");
    expect(readdirSync(staging)).toEqual(["manifest.json"]);
    mode = "swap-fail";
    expect(await run()).toMatchObject({
      state: "failed",
      error: RESTIC_INCOMPLETE_ERROR,
    });
    mode = "swap-ok";
    expect(await run()).toMatchObject({ state: "ok", snapshotId: "verified" });
    expect(warn).toHaveBeenCalledWith("backup.staging-cleanup-failed");
    expect(copies).toEqual(["private", "private", "private", "private"]);
    expect(readFileSync(sentinel, "utf8")).toBe("keep");
    rmSync(staging, { recursive: true });
    mkdirSync(staging);
    writeFileSync(join(staging, "interrupted"), "private");
    if (process.platform !== "win32")
      symlinkSync(manifest, join(staging, "manifest.json"));
    mode = "stage";
    const status = join(LIFE_STATE_DIR, "backup.json");
    rmSync(status, { force: true });
    mkdirSync(status);
    try {
      expect(await run()).toMatchObject({
        state: "failed",
        error: "staging: stage failed",
      });
      expect(readdirSync(staging)).toEqual([]);
    } finally {
      rmSync(status, { recursive: true });
    }
    expect(readFileSync(sentinel, "utf8")).toBe("keep");
  } finally {
    warn.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test("host-backup-initializes-before-snapshot: a missing repository is initialized before staging or backup", async (): Promise<void> => {
  const calls: string[] = [];
  const exec = (cmd: string[]) => {
    calls.push(cmd[1] ?? "");
    return Promise.resolve({
      code: cmd[1] === "cat" ? 10 : 0,
      killed: null,
      stderr: cmd[1] === "cat" ? "repository does not exist" : "",
      stdout:
        cmd[1] === "backup"
          ? '{"snapshot_id":"snapshot-new","total_bytes_processed":1}'
          : cmd[1] === "tag"
            ? '{"message_type":"changed","old_snapshot_id":"snapshot-new","new_snapshot_id":"snapshot-complete"}\n{"message_type":"summary","changed_snapshots":1}\n'
            : "",
      timedOut: false,
    });
  };
  await backup({
    exec,
    stage: () => {
      calls.push("stage");
      return fakeStage();
    },
  });
  expect(calls.slice(0, 4)).toStrictEqual(["cat", "init", "stage", "backup"]);
});

test("exit 3 on Sunday is incomplete: preserves prior okAt, skips complete tag and forget --prune; exit 0 qualifies and prunes", async (): Promise<void> => {
  const statusFile = join(LIFE_STATE_DIR, "backup.json");
  const prior = {
    bytes: 500,
    okAt: "2026-10-24T03:00:00.000Z",
    snapshot: "prior123",
  };
  writeJson(statusFile, prior);
  // Sunday 25 Oct 2026, noon local.
  setSystemTime(new Date(2026, 9, 25, 12));
  const cmds: string[][] = [];
  let backupCode = 3;
  const fakeExec = (cmd: string[]) => {
    cmds.push(cmd);
    if (cmd[1] === "backup") {
      return Promise.resolve({
        code: backupCode,
        killed: null,
        stderr: backupCode === 3 ? "Warning: skipped unreadable file" : "",
        stdout:
          '{"backup_end":"2026-10-25T12:00:05.000Z","snapshot_id":"test-snapshot","total_bytes_processed":999}\n',
        timedOut: false,
      });
    }
    if (cmd[1] === "tag") {
      return Promise.resolve({
        code: 0,
        killed: null,
        stderr: "",
        stdout:
          '{"message_type":"changed","old_snapshot_id":"test-snapshot","new_snapshot_id":"complete-id"}\n{"message_type":"summary","changed_snapshots":1}',
        timedOut: false,
      });
    }
    return Promise.resolve({
      code: 0,
      killed: null,
      stderr: "",
      stdout: "",
      timedOut: false,
    });
  };
  try {
    const log = spyOn(logs, "log");
    const ends = () =>
      log.mock.calls.filter(([kind]) => kind === "run.end").map(([, e]) => e);
    expect(await backup({ exec: fakeExec, stage: fakeStage })).toMatchObject({
      state: "failed",
    });
    expect(ends()).toEqual([]);
    // Exit 3 must NOT tag complete and must NOT run forget --prune or check.
    expect(cmds.map((c) => c[1])).toStrictEqual(["cat", "backup"]);
    expect(cmds[1]).toContain("--host");
    expect(cmds[1]).toContain("life");
    expect(cmds[1]).not.toContain("complete");
    expect(readBackup()).toStrictEqual({
      ...prior,
      error: RESTIC_INCOMPLETE_ERROR,
    });

    // Exit 0 qualifies with `tag --add complete` and runs Sunday `forget --prune` scoped to `daily,life,complete`.
    cmds.length = 0;
    backupCode = 0;
    expect(await backup({ exec: fakeExec, stage: fakeStage })).toMatchObject({
      state: "ok",
    });
    // Its end is in the log, so what the host did last night can be told from the log alone.
    expect(ends()).toEqual([{ ms: expect.any(Number), step: "backup" }]);
    log.mockRestore();
    expect(cmds.map((c) => c[1])).toStrictEqual([
      "cat",
      "backup",
      "check",
      "tag",
      "forget",
    ]);
    expect(cmds[3]).toStrictEqual([
      "restic",
      "tag",
      "--add",
      "complete",
      "test-snapshot",
      "--json",
    ]);
    expect(cmds[4]).toContain("daily,life,complete");
    expect(readBackup()).toStrictEqual({
      bytes: 999,
      okAt: "2026-10-25T12:00:05.000Z",
      snapshot: "complete",
      verifiedAt: new Date(2026, 9, 25, 12).toISOString(),
      verifiedHostId: readOrCreateHostId(),
      verifiedSnapshot: "complete-id",
    });
  } finally {
    setSystemTime();
    rmSync(statusFile, { force: true });
    rmSync(BACKUP_STAGING, { force: true, recursive: true });
  }
});

test("Life recovers dead config and Sunday maintenance locks but preserves an active lock and prior status", async () => {
  const root = mkdtempSync(join(tmpdir(), "life-lock-"));
  const before = settings().backup;
  const locks = join(root, "repo", "locks");
  mkdirSync(locks, { recursive: true });
  const lock = join(locks, Bun.SHA256.hash("lock", "hex"));
  setSettings({ backup: { repository: join(root, "repo") } });
  setSystemTime(new Date(2026, 9, 25, 12));
  try {
    let pid = 2147483647;
    const calls: string[] = [];
    const run = () =>
      backup({
        stage: fakeStage,
        exec: (cmd) => {
          const probe = cmd[2] === "lock";
          calls.push(probe ? "probe" : (cmd[1] ?? ""));
          if (cmd[1] === "tag") writeFileSync(lock, "lock");
          const blocked = !probe && existsSync(lock) && cmd[1] !== "tag";
          const stdout = probe
            ? JSON.stringify({
                pid,
                hostname: hostname(),
                time: "2026-01-01T00:00:00Z",
                exclusive: true,
              })
            : cmd[1] === "backup"
              ? '{"snapshot_id":"raw"}'
              : '{"new_snapshot_id":"verified"}';
          return Promise.resolve({
            code: blocked ? 11 : 0,
            stdout,
            stderr: "locked",
            timedOut: false,
            killed: null,
          });
        },
      });
    writeFileSync(lock, "lock");
    expect((await run()).state).toBe("ok");
    expect(calls).toEqual([
      "cat",
      "probe",
      "cat",
      "backup",
      "check",
      "tag",
      "forget",
      "probe",
      "forget",
    ]);
    pid = process.pid;
    calls.length = 0;
    writeFileSync(lock, "lock");
    expect((await run()).state).toBe("failed");
    expect(calls).toEqual(["cat", "probe"]);
    expect(existsSync(lock)).toBe(true);
    expect(readBackup()).toMatchObject({
      error: "restic cat config: locked",
      verifiedSnapshot: "verified",
    });
  } finally {
    setSystemTime();
    setSettings({ backup: before ?? null });
    rmSync(join(LIFE_STATE_DIR, "backup.json"), { force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("cross-process backup lock prevents an overlapping backup from wiping staging while held", async (): Promise<void> => {
  mkdirSync(dirname(BACKUP_LOCK), { recursive: true });
  mkdirSync(BACKUP_STAGING, { recursive: true });
  const sentinel = join(BACKUP_STAGING, "in-flight.txt");
  writeFileSync(sentinel, "active-run");
  const owner = takeOwned(BACKUP_LOCK, "other-backup");
  expect(owner).not.toBeNull();
  let hasStageStarted = false;
  const fakeExec = (cmd: string[]) =>
    Promise.resolve({
      code: 0,
      killed: null,
      stderr: "",
      stdout:
        cmd[1] === "backup"
          ? '{"backup_end":"2026-10-25T12:00:05.000Z","snapshot_id":"test-locked-snapshot","total_bytes_processed":10}\n'
          : cmd[1] === "tag"
            ? '{"message_type":"changed","old_snapshot_id":"test-locked-snapshot","new_snapshot_id":"test-locked-complete"}\n{"message_type":"summary","changed_snapshots":1}\n'
            : "",
      timedOut: false,
    });
  const staged = () => {
    hasStageStarted = true;
    return fakeStage();
  };
  let run: ReturnType<typeof backup> | undefined;
  try {
    run = backup({ exec: fakeExec, stage: staged });
    await Bun.sleep(180);
    // While lock is held, the waiting backup must neither start staging nor wipe BACKUP_STAGING.
    expect(hasStageStarted).toBe(false);
    expect(existsSync(sentinel)).toBe(true);
  } finally {
    releasePath(BACKUP_LOCK, owner ?? undefined);
  }
  expect(await run).toMatchObject({ state: "ok" });
  expect(hasStageStarted).toBe(true);
  rmSync(BACKUP_STAGING, { force: true, recursive: true });
});

test("settings-switches-preserve-config: paused backup neither reads its password command nor starts a snapshot", async (): Promise<void> => {
  const before = settings().backup;
  setSettings({
    backup: { off: true, password: "exit 9", repository: "/tmp/paused-repo" },
  });
  try {
    expect(await readBackupTarget()).toBeUndefined();
    expect(
      await backup({
        exec: () => {
          throw new Error("must not run restic");
        },
      })
    ).toStrictEqual({ state: "off" });
  } finally {
    setSettings({ backup: before ?? null });
  }
});

test("settings-setup-cli-owner-gates: backup start records its concrete setup write", (): void => {
  const before = settings().backup;
  const oldKey = existsSync(SECRETS.backupKey)
    ? readFileSync(SECRETS.backupKey)
    : undefined;
  const folder = mkdtempSync(join(tmpdir(), "backup-setup-"));
  try {
    setSettings({ backup: null });
    startBackup(folder);
    expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-1)).toMatchObject({
      act: "setting",
      from: "terminal",
      ref: "backup",
    });
  } finally {
    setSettings({ backup: before ?? null });
    if (oldKey) {
      writeFileSync(SECRETS.backupKey, oldKey);
    } else {
      rmSync(SECRETS.backupKey, { force: true });
    }
    rmSync(folder, { force: true, recursive: true });
  }
});

test("backup check: ready only when the key reads and the repository opens with it, or a local one's folder is there", async (): Promise<void> => {
  const before = settings().backup;
  const opens = (code: number) => {
    const commands: string[][] = [];
    const seen: Record<string, string | undefined>[] = [];
    const runExec = (
      cmd: string[],
      o: { env?: Record<string, string | undefined> } = {}
    ) => {
      commands.push(cmd);
      seen.push(o.env ?? {});
      return Promise.resolve({
        code,
        killed: null,
        stderr: "",
        stdout: "",
        timedOut: false,
      });
    };
    return { commands, runExec, seen };
  };
  const home = mkdtempSync(join(tmpdir(), "backup-check-"));
  const oldKey = existsSync(SECRETS.backupKey)
    ? readFileSync(SECRETS.backupKey)
    : undefined;
  try {
    writeSecret("backupKey", "made-up");
    setSettings({ backup: { repository: "~/made-up-backup" } });
    expect(await isBackupReady(opens(0).runExec)).toBe(true);
    setSettings({
      backup: {
        repository: join(home, "a", "b", "restic"),
      },
    });
    // Local and not made yet: ready only once its folder (or the one above) is there.
    expect(await isBackupReady(opens(0).runExec)).toBe(false);
    mkdirSync(join(home, "a"));
    expect(await isBackupReady(opens(1).runExec)).toBe(true);
    // Made: restic must open it with the key.
    mkdirSync(join(home, "a", "b", "restic"), { recursive: true });
    writeFileSync(join(home, "a", "b", "restic", "config"), "");
    expect(await isBackupReady(opens(1).runExec)).toBe(false);
    const ok = opens(0);
    const ready = await isBackupReady(ok.runExec);
    expect(ok.commands).toEqual([["restic", "cat", "config", "--no-lock"]]);
    expect(ready).toBe(true);
    // What `backup check` prints, as Life.app's `BackupCheck` decodes it.
    expectWire("life_backup_check", { ready });
    expect(ok.seen[0]).toMatchObject({
      RESTIC_PASSWORD: "made-up",
      RESTIC_REPOSITORY: join(home, "a", "b", "restic"),
    });
    // A backend: always asked.
    setSettings({
      backup: {
        repository: "s3:example.invalid/made-up",
      },
    });
    const remote = opens(1);
    expect(await isBackupReady(remote.runExec)).toBe(false);
    expect(remote.commands).toEqual([["restic", "cat", "config"]]);
    rmSync(SECRETS.backupKey);
    expect(await isBackupReady(opens(0).runExec)).toBe(false);
    // A failed legacy command cannot open the repository either.
    setSettings({
      backup: {
        password: "exit 1",
        repository: "s3:example.invalid/made-up",
      },
    });
    expect(await isBackupReady(opens(0).runExec)).toBe(false);
  } finally {
    if (oldKey) {
      writeFileSync(SECRETS.backupKey, oldKey);
    } else {
      rmSync(SECRETS.backupKey, { force: true });
    }
    rmSync(home, { force: true, recursive: true });
    setSettings({ backup: before ?? null });
  }
});

test("host-backup-verified-after-each-run: non-Sunday verification failure preserves the last verified snapshot", async (): Promise<void> => {
  const statusFile = join(LIFE_STATE_DIR, "backup.json");
  const verifiedAt = "2026-10-24T03:00:00.000Z";
  writeJson(statusFile, { verifiedAt, verifiedSnapshot: "prior" });
  setSystemTime(new Date("2026-10-26T12:00:00.000Z"));
  const calls: string[] = [];
  const run = (cmd: string[]) => {
    calls.push(cmd[1] ?? "");
    return Promise.resolve({
      code: cmd[1] === "check" ? 1 : 0,
      killed: null,
      stderr: cmd[1] === "check" ? "damaged repository" : "",
      stdout:
        cmd[1] === "backup"
          ? '{"snapshot_id":"new-pretag","total_bytes_processed":12}\n'
          : cmd[1] === "tag"
            ? '{"message_type":"changed","old_snapshot_id":"new-pretag","new_snapshot_id":"new"}\n{"message_type":"summary","changed_snapshots":1}\n'
            : "",
      timedOut: false,
    });
  };
  try {
    expect(await backup({ exec: run, stage: fakeStage })).toMatchObject({
      state: "failed",
    });
    // Failed check must never tag `complete` so restore never offers the failed snapshot.
    expect(calls).toStrictEqual(["cat", "backup", "check"]);
    expect(readBackup()).toMatchObject({
      verifiedAt,
      verifiedSnapshot: "prior",
      verifyError: "damaged repository",
    });
    expect(readBackup()?.snapshot).toBeUndefined();
    expect(readBackup()?.error).toContain("damaged repository");
  } finally {
    setSystemTime();
    rmSync(statusFile, { force: true });
  }
});

test("isLocalRepository recognizes Windows drive-letter and UNC paths while keeping remote backends remote", (): void => {
  for (const local of [
    "C:\\Users\\ada\\OneDrive\\Life backup\\restic",
    "D:/Backups/life",
    "\\\\server\\share\\restic",
    "/Users/ada/backup",
    "./backup",
    "../backup",
    "relative/backup",
  ]) {
    expect(isLocalRepository(local)).toBe(true);
  }
  for (const remote of [
    "s3:https://example.invalid/bucket",
    "rest:https://example.invalid/life",
    "b2:bucket:path",
  ]) {
    expect(isLocalRepository(remote)).toBe(false);
  }
});

test("verified backup writes active-host.json, refuses when another host is active, and never clobbers a mid-backup takeover", async (): Promise<void> => {
  const { readActiveHostLease, writeActiveHostLease, clearParkedState } =
    await import("./move-lease");
  const before = settings().backup;
  const dir = mkdtempSync(join(tmpdir(), "life-backup-lease-"));
  const repo = join(dir, "Life backup", "restic");
  mkdirSync(repo, { recursive: true });
  setSettings({ backup: { password: "echo made-up", repository: repo } });
  const okRun = (cmd: string[]) =>
    Promise.resolve({
      code: 0,
      killed: null,
      stderr: "",
      stdout:
        cmd[1] === "backup"
          ? '{"snapshot_id":"snap-1","total_bytes_processed":10}\n'
          : cmd[1] === "tag"
            ? '{"message_type":"changed","old_snapshot_id":"snap-1","new_snapshot_id":"snap-1-ok"}\n'
            : "",
      timedOut: false,
    });
  try {
    // A parked lease from a previous host allows this host to verify and claim active ownership.
    const parkedOtherId = "aaaaaaaa-bbbb-cccc-dddd-000000000000";
    writeActiveHostLease(repo, {
      hostId: parkedOtherId,
      parkedAt: "2026-12-29T01:00:00.000Z",
      platform: "darwin",
      state: "parked",
      updatedAt: "2026-12-29T01:00:00.000Z",
      version: 1,
    });
    expect(await backup({ exec: okRun, stage: fakeStage })).toMatchObject({
      state: "ok",
    });
    expect(readActiveHostLease(repo)).toMatchObject({
      hostId: readOrCreateHostId(),
      lifeSnapshotId: "snap-1-ok",
      state: "active",
    });

    const otherId = "cccccccc-dddd-eeee-ffff-111111111111";
    const midTakeoverRun = (cmd: string[]) => {
      if (cmd[1] === "check") {
        writeActiveHostLease(repo, {
          hostId: otherId,
          platform: "win32",
          state: "active",
          updatedAt: "2026-12-29T02:00:00.000Z",
          version: 1,
        });
      }
      return okRun(cmd);
    };
    await backup({ exec: midTakeoverRun, stage: fakeStage });
    expect(readActiveHostLease(repo)?.hostId).toBe(otherId);

    expect(await backup({ exec: okRun, stage: fakeStage })).toMatchObject({
      error: "Another computer took over Life.",
      state: "failed",
    });
  } finally {
    clearParkedState();
    setSettings({ backup: before ?? null });
    rmSync(dir, { force: true, recursive: true });
  }
});

test("readRecoveryKey fails closed on empty key file and recoveryKeyForNewInstall marks KEY_UNSAVED only when creating backup.key", (): void => {
  const prevKey = existsSync(SECRETS.backupKey)
    ? readFileSync(SECRETS.backupKey)
    : undefined;
  const prevUnsaved = existsSync(KEY_UNSAVED)
    ? readFileSync(KEY_UNSAVED)
    : undefined;
  try {
    rmSync(SECRETS.backupKey, { force: true });
    rmSync(KEY_UNSAVED, { force: true });
    expect(readRecoveryKey()).toBeUndefined();

    // Empty / whitespace file must throw instead of returning undefined and getting overwritten.
    mkdirSync(dirname(SECRETS.backupKey), { recursive: true });
    writeFileSync(SECRETS.backupKey, "  \n");
    expect(() => readRecoveryKey()).toThrow("empty");
    expect(() => recoveryKeyForNewInstall()).toThrow("empty");
    expect(existsSync(KEY_UNSAVED)).toBe(false);
    expect(readFileSync(SECRETS.backupKey, "utf8")).toBe("  \n");

    // Creating a new key writes KEY_UNSAVED with flag wx (preserving an existing UNTIL_PAIRED mark).
    rmSync(SECRETS.backupKey, { force: true });
    writeFileSync(KEY_UNSAVED, UNTIL_PAIRED);
    const created = recoveryKeyForNewInstall();
    expect(created).toMatch(PRINTED_KEY);
    expect(readFileSync(SECRETS.backupKey, "utf8")).toBe(created);
    expect(readFileSync(KEY_UNSAVED, "utf8")).toBe(UNTIL_PAIRED);

    // Once saved, a second call reads the existing key and never recreates KEY_UNSAVED.
    saidKeySaved();
    expect(recoveryKeyForNewInstall()).toBe(created);
    expect(existsSync(KEY_UNSAVED)).toBe(false);

    // Concurrent race: another writer creates backup.key before linkSync -> winner is returned and KEY_UNSAVED is not written.
    rmSync(SECRETS.backupKey, { force: true });
    const raceSpy = spyOn(files, "isThere").mockImplementationOnce((path) => {
      writeFileSync(path, "concurrent-winner-key\n");
      return false;
    });
    try {
      expect(recoveryKeyForNewInstall()).toBe("concurrent-winner-key");
      expect(existsSync(KEY_UNSAVED)).toBe(false);
    } finally {
      raceSpy.mockRestore();
    }
  } finally {
    if (prevKey === undefined) {
      rmSync(SECRETS.backupKey, { force: true });
    } else {
      writeFileSync(SECRETS.backupKey, prevKey);
    }
    if (prevUnsaved === undefined) {
      rmSync(KEY_UNSAVED, { force: true });
    } else {
      writeFileSync(KEY_UNSAVED, prevUnsaved);
    }
  }
});
