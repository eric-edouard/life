import { afterAll, expect, setSystemTime, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HOUR } from "../../core/clock";
import { writeJson } from "../../core/files";
import { rowsOf } from "../../core/jsonl";
import { releasePath, takeOwned } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { HOME } from "../../core/platform";
import { RESTIC_INCOMPLETE_ERROR } from "../../core/restic";
import { SECRETS } from "../../core/secret";
import { setSettings, settings } from "../../core/settings";
import { OwnerChange } from "../../records/owner-change";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { OWNER_CHANGES } from "../settings/owner-changes";
import {
  BACKUP_LOCK,
  BACKUP_STAGING,
  backup,
  backupLine,
  backupSettingsOf,
  cloudFoldersOf,
  isBackupReady,
  passwordOf,
  readBackup,
  readBackupTarget,
  startBackup,
} from "./backup";

afterAll(() => setSystemTime());

/** The backup key as `backup start` prints it: one word, long enough to be minted. */
const PRINTED_KEY = /^\S{40,}$/;
/** What a folder has free, as the Finder writes it. */
const FREE_SPACE = /^\d+(?:\.\d)? (?:GB|TB)$/;

test("the backup line is flagged when the last run went wrong or the last snapshot is over 48 h old", () => {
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

test("the cloud folders setup offers: iCloud Drive, then each Google Drive's, then each OneDrive's", () => {
  const home = mkdtempSync(join(tmpdir(), "life-home-"));
  const mkdir = (path: string) =>
    mkdirSync(join(home, path), { recursive: true });
  try {
    expect(cloudFoldersOf(home)).toEqual([]);
    mkdir("Library/CloudStorage/OneDrive-Personal");
    mkdir("Library/CloudStorage/GoogleDrive-ada@example.test/My Drive");
    mkdir("Library/Mobile Documents/com~apple~CloudDocs");
    // Each carries what its volume has free, as the Finder writes it, read here and not by the app.
    const free = expect.stringMatching(FREE_SPACE);
    expect(cloudFoldersOf(home)).toEqual([
      {
        free,
        name: "iCloud Drive",
        path: join(home, "Library/Mobile Documents/com~apple~CloudDocs"),
      },
      {
        free,
        name: "Google Drive",
        path: join(
          home,
          "Library/CloudStorage/GoogleDrive-ada@example.test/My Drive"
        ),
      },
      {
        free,
        name: "OneDrive",
        path: join(home, "Library/CloudStorage/OneDrive-Personal"),
      },
    ]);
    // What `backup folders` prints, as Life.app's `CloudFolder` decodes it (the made-up home and free space steadied).
    expectWire(
      "life_backup_folders",
      cloudFoldersOf(home).map((f) => ({
        ...f,
        free: "12.3 GB",
        path: f.path.replace(home, "/Users/made-up"),
      }))
    );
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("Windows' cloud folders: each OneDrive its variables name, then Google Drive's My Drive", () => {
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
  ).toEqual([
    { name: "OneDrive", path: "C:\\Users\\ada\\OneDrive" },
    { name: "OneDrive", path: "C:\\Users\\ada\\OneDrive - Example" },
    { name: "Google Drive", path: "G:\\My Drive" },
  ]);
  // Nothing mounted, no variable: nothing offered.
  expect(
    cloudFoldersOf(home, { env: {}, exists: () => false, windows: true })
  ).toEqual([]);
  // Google Drive's mirror mode: `My Drive` in his home.
  expect(
    cloudFoldersOf(home, {
      env: {},
      exists: exists([`${home}\\My Drive`]),
      windows: true,
    })
  ).toEqual([{ name: "Google Drive", path: `${home}\\My Drive` }]);
});

test("a new install's backup setting is a repository in the cloud folder, its password Life's own key file", () => {
  // No shell command at all: restic reads `SECRETS.backupKey` itself (`--password-file`), on Windows too.
  expect(backupSettingsOf("/cloud/iCloud Drive")).toEqual({
    repository: "/cloud/iCloud Drive/Life backup/restic",
  });
});

test("restic is told the password by Life's key file for a setting Life made, by the old setting's command", () => {
  // An older setting stores a shell command, whose output `sh` prints; one Life makes has none, and restic reads its key
  // file itself (`--password-file`), on Windows too.
  expect(passwordOf({})).toEqual({ RESTIC_PASSWORD_FILE: SECRETS.backupKey });
  expect(passwordOf({ password: "echo made-up" })).toEqual({
    RESTIC_PASSWORD_COMMAND: "echo made-up",
  });
});

test("Life's backup target is the setting resolved: the repository expanded, the password its command's output", async () => {
  // The test run's settings name `echo made-up` and `~/made-up-backup`.
  expect(await readBackupTarget()).toEqual({
    password: "made-up",
    repository: join(HOME, "made-up-backup"),
  });
});

test("a backup setting with no password and no key file is no backup target, never a failure", async () => {
  const before = settings().backup;
  // A setting Life made: restic reads the key file, and this test run has none.
  setSettings({ backup: { repository: "~/made-up-backup" } });
  try {
    expect(await readBackupTarget()).toBeUndefined();
  } finally {
    setSettings({ backup: before ?? null });
  }
});

test("a setting Life made reads its password from Life's key file, once that file is there", async () => {
  const before = settings().backup;
  setSettings({ backup: { repository: "~/made-up-backup" } });
  try {
    mkdirSync(dirname(SECRETS.backupKey), { recursive: true });
    writeFileSync(SECRETS.backupKey, " made-up-restic-key\n");
    expect(await readBackupTarget()).toEqual({
      password: "made-up-restic-key",
      repository: join(HOME, "made-up-backup"),
    });
  } finally {
    rmSync(SECRETS.backupKey, { force: true });
    setSettings({ backup: before ?? null });
  }
});

test("backup start sets one only in the folder it is given, once, never in one that already holds a Life backup, and prints its key; backup folders lists what setup offers", () => {
  const folder = mkdtempSync(join(tmpdir(), "life-init-"));
  const cloud = join(folder, "cloud");
  const entry = join(import.meta.dir, "../../desk/life-entry.ts");
  // A new install each time (`init` runs once), then its commands: its backup setting and key, or the exit code.
  const attempt = (...commands: string[][]) => {
    const install = mkdtempSync(join(folder, "install-"));
    const state = join(install, "state");
    const run = (args: string[]) =>
      Bun.spawnSync(["bun", entry, ...args], {
        env: {
          ...process.env,
          HOME: install,
          LIFE_MACHINE_DIR: join(install, "machine"),
          LIFE_OWNER_DATA_DIR: join(install, "data"),
          LIFE_STATE_DIR: state,
          NODE_ENV: "",
        },
      });
    run(["init", "--name", "Ada Example", "--engine", "openrouter"]);
    let last: { exitCode: number; stdout: Uint8Array } = {
      exitCode: 0,
      stdout: new Uint8Array(),
    };
    for (const command of commands) {
      last = run(command);
    }
    if (last.exitCode !== 0) {
      return last.exitCode;
    }
    const saved = JSON.parse(
      readFileSync(join(state, "settings.json"), "utf8")
    );
    const keyFile = join(state, "backup.key");
    return {
      backup: saved.backup,
      key: existsSync(keyFile)
        ? readFileSync(keyFile, "utf8").trim()
        : undefined,
      printed: new TextDecoder().decode(last.stdout).trim(),
    };
  };
  const start = ["backup", "start", cloud];
  try {
    expect(attempt(start)).toBe(2);
    expect(attempt()).toMatchObject({ backup: undefined, key: undefined });
    mkdirSync(cloud);
    const made = attempt(start);
    expect(made).toMatchObject({
      backup: { repository: join(cloud, "Life backup", "restic") },
    });
    // The key it prints once is the one it keeps.
    if (typeof made !== "object") {
      throw new Error(`backup start failed: ${made}`);
    }
    expect(made.printed).toMatch(PRINTED_KEY);
    expect(made.printed).toBe(made.key ?? "");
    // A second start in the same install refuses: one backup per install.
    expect(attempt(start, ["backup", "start", folder])).toBe(2);
    mkdirSync(join(cloud, "Life backup", "restic"), { recursive: true });
    expect(attempt(start)).toBe(2);
    // What setup offers: the cloud folders of this home, none here.
    const offered = Bun.spawnSync(["bun", entry, "backup", "folders"], {
      env: { ...process.env, HOME: folder },
    });
    expect(JSON.parse(offered.stdout.toString())).toEqual([]);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
}, 60_000);

test("a backup whose repository isn't there yet makes one: `restic init` before the first snapshot", () => {
  const folder = mkdtempSync(join(tmpdir(), "life-restic-"));
  const bin = join(folder, "bin");
  mkdirSync(bin);
  const log = join(folder, "restic.log");
  // A stand-in for restic: it records each command, finds no repository, and answers the snapshot with one line of JSON.
  writeFileSync(
    join(bin, "restic"),
    `#!/bin/sh
echo "$@" >> '${log}'
case "$1" in
  cat) echo "Fatal: unable to open config file: no repository" >&2; exit 1;;
  backup) echo '{"total_bytes_processed":0,"backup_end":"2026-10-15T03:00:00.000Z","snapshot_id":"abcd1234efgh"}';;
esac
exit 0
`,
    { mode: 0o755 }
  );
  const install = mkdtempSync(join(folder, "install-"));
  const state = join(install, "state");
  const env = {
    ...process.env,
    HOME: install,
    LIFE_MACHINE_DIR: join(install, "machine"),
    LIFE_OWNER_DATA_DIR: join(install, "data"),
    LIFE_STATE_DIR: state,
    NODE_ENV: "",
    PATH: `${bin}:${process.env.PATH}`,
  };
  const run = (args: string[]) =>
    Bun.spawnSync(
      ["bun", join(import.meta.dir, "../../desk/life-entry.ts"), ...args],
      { env }
    );
  try {
    const init = run([
      "init",
      "--name",
      "Ada Example",
      "--engine",
      "openrouter",
    ]);
    expect(init.exitCode).toBe(0);
    // A backup whose repository nothing has made yet (voice off, or its first snapshot not run).
    const settingsFile = join(state, "settings.json");
    writeFileSync(
      settingsFile,
      JSON.stringify({
        ...JSON.parse(readFileSync(settingsFile, "utf8")),
        backup: { repository: join(folder, "restic") },
      })
    );
    // Its exit code is the night's, staging included; the repository is made either way.
    run(["backup"]);
    expect(readFileSync(log, "utf8").split("\n").slice(0, 2)).toEqual([
      "cat config",
      "init",
    ]);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
}, 60_000);

const fakeStage = () =>
  Promise.resolve({
    counts: { head: null, lines: {}, rows: {} },
    createdAt: "2026-10-25T12:00:00.000Z",
    files: [],
    format: 1,
    leftOut: {
      codex: "",
      env: [],
      keychain: "",
      secrets: "",
    },
    projectFilesLeftOut: [],
  });

test("exit 3 on Sunday is incomplete: preserves prior okAt, skips complete tag and forget --prune; exit 0 qualifies and prunes", async () => {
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
          '{"backup_end":"2026-10-25T12:00:05.000Z","snapshot_id":"snap98765432","total_bytes_processed":999}\n',
      });
    }
    return Promise.resolve({ code: 0, killed: null, stderr: "", stdout: "" });
  };
  try {
    expect(await backup({ exec: fakeExec as never, stage: fakeStage })).toBe(1);
    // Exit 3 must NOT tag complete and must NOT run forget --prune or check.
    expect(cmds.map((c) => c[1])).toEqual(["cat", "backup"]);
    expect(cmds[1]).toContain("--host");
    expect(cmds[1]).toContain("life");
    expect(cmds[1]).not.toContain("complete");
    expect(readBackup()).toEqual({
      ...prior,
      error: RESTIC_INCOMPLETE_ERROR,
    });

    // Exit 0 qualifies with `tag --add complete` and runs Sunday `forget --prune` scoped to `daily,life,complete`.
    cmds.length = 0;
    backupCode = 0;
    expect(await backup({ exec: fakeExec as never, stage: fakeStage })).toBe(0);
    expect(cmds.map((c) => c[1])).toEqual([
      "cat",
      "backup",
      "tag",
      "forget",
      "check",
    ]);
    expect(cmds[2]).toEqual([
      "restic",
      "tag",
      "--add",
      "complete",
      "snap98765432",
    ]);
    expect(cmds[3]).toContain("daily,life,complete");
    expect(readBackup()).toEqual({
      bytes: 999,
      okAt: "2026-10-25T12:00:05.000Z",
      snapshot: "snap9876",
    });
  } finally {
    setSystemTime();
    rmSync(statusFile, { force: true });
    rmSync(BACKUP_STAGING, { force: true, recursive: true });
  }
});

test("cross-process backup lock prevents an overlapping backup from wiping staging while held", async () => {
  mkdirSync(dirname(BACKUP_LOCK), { recursive: true });
  mkdirSync(BACKUP_STAGING, { recursive: true });
  const sentinel = join(BACKUP_STAGING, "in-flight.txt");
  writeFileSync(sentinel, "active-run");
  const owner = takeOwned(BACKUP_LOCK, "other-backup");
  expect(owner).not.toBeNull();
  let stageStarted = false;
  const fakeExec = (cmd: string[]) =>
    Promise.resolve({
      code: 0,
      killed: null,
      stderr: "",
      stdout:
        cmd[1] === "backup"
          ? '{"backup_end":"2026-10-25T12:00:05.000Z","snapshot_id":"lock12345678","total_bytes_processed":10}\n'
          : "",
    });
  const staged = () => {
    stageStarted = true;
    return fakeStage();
  };
  let run: Promise<number> | undefined;
  try {
    run = backup({ exec: fakeExec as never, stage: staged });
    await Bun.sleep(180);
    // While lock is held, the waiting backup must neither start staging nor wipe BACKUP_STAGING.
    expect(stageStarted).toBe(false);
    expect(existsSync(sentinel)).toBe(true);
  } finally {
    releasePath(BACKUP_LOCK, owner ?? undefined);
  }
  expect(await run).toBe(0);
  expect(stageStarted).toBe(true);
  rmSync(BACKUP_STAGING, { force: true, recursive: true });
});

test("settings-switches-preserve-config: paused backup neither reads its password command nor starts a snapshot", async () => {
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
    ).toBe(0);
  } finally {
    setSettings({ backup: before ?? null });
  }
});

test("settings-setup-cli-owner-gates: backup start records its concrete setup write", () => {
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

test("backup check: ready only when the key reads and the repository opens with it, or a local one's folder is there", async () => {
  const before = settings().backup;
  const opens = (code: number) => {
    const seen: Record<string, string | undefined>[] = [];
    const runExec = (
      _: string[],
      o: { env?: Record<string, string | undefined> } = {}
    ) => {
      seen.push(o.env ?? {});
      return Promise.resolve({ code, stderr: "", stdout: "" });
    };
    return { runExec: runExec as never, seen };
  };
  const home = mkdtempSync(join(tmpdir(), "backup-check-"));
  try {
    // The test run's setting: `~/made-up-backup` under a home that has it not, its password `echo made-up`.
    expect(await isBackupReady(opens(0).runExec)).toBe(true);
    setSettings({
      backup: {
        password: "echo made-up",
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
        password: "echo made-up",
        repository: "s3:example.invalid/made-up",
      },
    });
    expect(await isBackupReady(opens(1).runExec)).toBe(false);
    // No key to read: never ready.
    setSettings({
      backup: { password: "exit 1", repository: "s3:example.invalid/made-up" },
    });
    expect(await isBackupReady(opens(0).runExec)).toBe(false);
  } finally {
    rmSync(home, { force: true, recursive: true });
    setSettings({ backup: before ?? null });
  }
});
