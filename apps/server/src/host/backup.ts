import { randomBytes } from "node:crypto";
import {
  existsSync,
  readdirSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { clock, HOUR } from "../core/clock";
import { readJson } from "../core/files";
import { isOn } from "../core/outputs";
import { LIFE_STATE_DIR } from "../core/paths";
import { HOME, MACHINE_DIR } from "../core/platform";
import { exec } from "../core/proc";
import { SECRETS, writeSecret } from "../core/secret";
import { expand, readSettings, setSettings, settings } from "../core/settings";
import { localTime } from "../memory/zones";
import { freeSpaceOf } from "./computer";
import { type Manifest, stage } from "./export";

// The daily restic snapshot (docs/operations.md, "Backups and exports") to the `backup` setting's repository, run by
// the nightly's tick (`afterNightDue`). Without the setting there is no backup, and the report says it is off.
const STAGING = join(MACHINE_DIR, "backup-staging");
const STATUS = join(LIFE_STATE_DIR, "backup.json");

/** The last good snapshot (when, its size, its id) and what went wrong in the last run. */
interface Status {
  bytes?: number;
  error?: string;
  okAt?: string;
  /** A project's files the last staging left out (`leftOut.projectFiles`): a warning, never a failure. */
  projectFilesLeftOut?: string[];
  snapshot?: string;
}

export const readBackup = () => readJson<Status>(STATUS);
/** No good snapshot in the last 48 h. */
export const backupOld = (now: Date, s = readBackup()) =>
  !s?.okAt || now.getTime() - Date.parse(s.okAt) > 48 * HOUR;
/** The backup card's warning short of a failure: its last snapshot over 48 h old, else a project's files left out. */
export function backupWarningOf(now: Date, s: Status | undefined) {
  if (backupOld(now, s)) {
    return "old";
  }
  return s?.projectFilesLeftOut ? "files left out" : null;
}
export const backupSize = (s = readBackup()) =>
  `${((s?.bytes ?? 0) / 1e9).toFixed(1)} GB`;

/** A cloud folder setup offers a copy in: the name he knows it by, its path, and what its volume has free there. */
interface CloudFolder {
  free: string;
  name: string;
  path: string;
}

/** What the volume holding `path` has free, in the Finder's words (`freeSpaceOf`). */
const readFreeAt = (path: string) => {
  const { bavail, bsize } = statfsSync(path);
  return freeSpaceOf(bavail * bsize);
};

/**
 * The cloud folders on this computer, each with the name he knows it by, in the order setup offers them (the first
 * preselected): iCloud Drive, then each Google Drive's My Drive, then each OneDrive. `bun life backup folders` prints
 * them, with each one's free space (`free`, read here, so no host reads a disk its own way).
 */
export function cloudFoldersOf(home = HOME): CloudFolder[] {
  const storage = join(home, "Library/CloudStorage");
  const folders = existsSync(storage) ? readdirSync(storage).sort() : [];
  return [
    {
      name: "iCloud Drive",
      path: join(home, "Library/Mobile Documents/com~apple~CloudDocs"),
    },
    ...folders
      .filter((f) => f.startsWith("GoogleDrive-"))
      .map((f) => ({
        name: "Google Drive",
        path: join(storage, f, "My Drive"),
      })),
    ...folders
      .filter((f) => f.startsWith("OneDrive"))
      .map((f) => ({ name: "OneDrive", path: join(storage, f) })),
  ]
    .filter((f) => existsSync(f.path))
    .map((f) => ({ ...f, free: readFreeAt(f.path) }));
}

/** A new install's `backup` setting: a repository in the folder he picked, its password Life's own secret (`startBackup` mints it). */
export const backupSettingsOf = (folder: string) => ({
  password: `cat '${SECRETS.backupKey}'`,
  repository: join(folder, "Life backup", "restic"),
});

/**
 * `bun life backup start <folder>` (setup's Backups step): a new backup in `folder`, its password minted here and printed
 * once, and voice's daily snapshot into it too (automatic).
 */
export function startBackup(folder: string): string {
  const dir = resolve(folder);
  const { repository } = backupSettingsOf(dir);
  const isFolder =
    statSync(dir, { throwIfNoEntry: false })?.isDirectory() &&
    !existsSync(repository);
  if (!isFolder) {
    throw new Error(`backup: needs a folder with no Life backup in it: ${dir}`);
  }
  const before = readSettings();
  if (before.backup) {
    throw new Error("backup: a backup is already set");
  }
  const key = randomBytes(32).toString("base64url");
  writeSecret("backupKey", key);
  setSettings({
    backup: backupSettingsOf(dir),
    voice: { ...before.voice, backups: true },
  });
  return key;
}

/**
 * Life's `backup` setting as voice needs it, its password read the way restic reads its command (`RESTIC_PASSWORD_COMMAND`):
 * none when no backup is set, or when the command fails.
 */
export async function readBackupTarget() {
  const target = settings().backup;
  if (!target) {
    return;
  }
  const r = await exec(["sh", "-c", target.password]);
  const password = r.stdout.trim();
  return r.code === 0 && password
    ? { password, repository: expand(target.repository) }
    : undefined;
}

/** The nightly report's line, flagged when the last run went wrong or the last snapshot is over 48 h old. */
export function backupLine(now: Date, s = readBackup()) {
  if (!isOn("backup")) {
    return "Backup: off";
  }
  const size = backupSize(s);
  const last = s?.okAt ? `${localTime(s.okAt)}, ${size}` : "none";
  const old = backupOld(now, s);
  const leftOut =
    s?.projectFilesLeftOut &&
    `project files left out: ${s.projectFilesLeftOut.join(", ")}`;
  return `Last backup: ${[last, s?.error, leftOut, old && "OVER 48 H OLD"].filter(Boolean).join(" · ")}`;
}

/**
 * `bun life backup`: stages everything Life holds (`stage`, an export), snapshots it, and on Sundays forgets, prunes
 * and checks.
 */
export async function backup() {
  const target = settings().backup;
  if (!target) {
    return 0;
  }
  const env = {
    ...process.env,
    RESTIC_PASSWORD_COMMAND: target.password,
    RESTIC_REPOSITORY: expand(target.repository),
  };
  const missed: string[] = [];
  const run = async (cmd: string[]) => {
    const r = await exec(cmd, { env, timeout: HOUR });
    if (r.code !== 0) {
      const what = cmd.slice(0, 3).join(" ");
      missed.push(`${what}: ${r.stderr.trim().slice(-300)}`);
    }
    return r;
  };
  // Last night's hashes, read before its staging goes: a file of the same size and mtime is not hashed again.
  const last = readJson<Manifest>(join(STAGING, "manifest.json"))?.files;
  rmSync(STAGING, { force: true, recursive: true });
  let leftOut: string[];
  try {
    leftOut = (await stage(STAGING, undefined, last)).leftOut.projectFiles;
  } catch (e) {
    // No snapshot of half a staging: the day's tries go on (the lock is free again soon), the report says why.
    writeFileSync(
      STATUS,
      `${JSON.stringify({ ...readJson<Status>(STATUS), error: `staging: ${(e as Error).message}` })}\n`
    );
    console.error(clock().toISOString(), `staging: ${(e as Error).message}`);
    rmSync(STAGING, { force: true, recursive: true });
    return 1;
  }
  // Host `life`: the Mac's name changes with the network, and restic groups snapshots by host. The staging is
  // cloned anew each night (new inodes and ctimes, the same mtimes): only content changes are read again. Exit 3:
  // saved without the paths it could not read.
  const r = await run([
    ..."restic backup --json --quiet --tag daily --host life --ignore-inode --ignore-ctime".split(
      " "
    ),
    STAGING,
  ]);
  const sum =
    (r.code === 0 || r.code === 3) &&
    JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "");
  // ponytail: a Sunday the Mac never wakes skips that week's pass; track the last pass if that ever matters.
  if (sum && clock().getDay() === 0) {
    const forget =
      "forget --tag daily --group-by host,tags --keep-daily 14 --keep-weekly 8 --keep-monthly 24 --prune";
    await run(["restic", ...forget.split(" ")]);
    await run(["restic", "check", "--read-data-subset=5%"]);
  }
  const status: Status = {
    ...readJson<Status>(STATUS),
    ...(sum && {
      bytes: sum.total_bytes_processed,
      okAt: sum.backup_end,
      snapshot: sum.snapshot_id.slice(0, 8),
    }),
    error: missed.join("; ") || undefined,
    projectFilesLeftOut: leftOut.length > 0 ? leftOut : undefined,
  };
  writeFileSync(STATUS, `${JSON.stringify(status)}\n`);
  // The nightly's launchd log keeps every run's errors; the status only the last.
  console.error(clock().toISOString(), status.error ?? "ok");
  return Number(missed.length > 0);
}
