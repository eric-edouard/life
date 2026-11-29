import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOUR } from "../core/clock";
import { HOME } from "../core/platform";
import { SECRETS } from "../core/secret";
import {
  backupLine,
  backupSettingsOf,
  backupWarningOf,
  cloudFoldersOf,
  readBackupTarget,
} from "./backup";

/** The backup key as `backup start` prints it: one word, long enough to be minted. */
const PRINTED_KEY = /^\S{40,}$/;
/** What a folder has free, as the Finder writes it. */
const FREE_SPACE = /^\d+(\.\d)? (GB|TB)$/;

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
  expect(backupWarningOf(hours(1), s)).toBeNull();
  expect(
    backupWarningOf(hours(1), { ...s, projectFilesLeftOut: ["x.sock"] })
  ).toBe("files left out");
  expect(backupWarningOf(hours(49), s)).toBe("old");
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
  } finally {
    rmSync(home, { force: true, recursive: true });
  }
});

test("a new install's backup setting is a repository in the cloud folder, its password Life's own secret", () => {
  expect(backupSettingsOf("/cloud/iCloud Drive")).toEqual({
    password: `cat '${SECRETS.backupKey}'`,
    repository: "/cloud/iCloud Drive/Life backup/restic",
  });
});

test("Life's backup target is the setting resolved: the repository expanded, the password its command's output", async () => {
  // The test run's settings name `echo made-up` and `~/made-up-backup`.
  expect(await readBackupTarget()).toEqual({
    password: "made-up",
    repository: join(HOME, "made-up-backup"),
  });
});

test("backup start sets one only in the folder it is given, once, never in one that already holds a Life backup, and prints its key; backup folders lists what setup offers", () => {
  const folder = mkdtempSync(join(tmpdir(), "life-init-"));
  const cloud = join(folder, "cloud");
  const entry = join(import.meta.dir, "../desk/life-entry.ts");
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
      voiceBackups: saved.voice?.backups,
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
      voiceBackups: true,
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
