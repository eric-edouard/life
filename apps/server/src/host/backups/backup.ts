import { randomBytes } from "node:crypto";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { clock, HOUR } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { oneAtATimeAcross } from "../../core/lock";
import { isOn } from "../../core/outputs";
import { LIFE_STATE_DIR } from "../../core/paths";
import { HOME, MACHINE_DIR, WINDOWS } from "../../core/platform";
import { exec } from "../../core/proc";
import {
  interpretResticBackup,
  isNoResticRepository,
  parseResticSummary,
  RESTIC_CHECK_ARGS,
  resticBackupArgs,
  resticCompleteTagArgs,
  resticForgetArgs,
} from "../../core/restic";
import { SECRETS, writeSecret } from "../../core/secret";
import { expand, setSettings, settings } from "../../core/settings";
import { localTime } from "../../memory/time/zone-store";
import { recordOwnerChange } from "../settings/owner-changes";
import { freeSpaceOf } from "../setup/computer";
import type { Manifest } from "./export";
import { stage } from "./export";

// The daily restic snapshot (docs/operations.md, "Backups and exports") to the `backup` setting's repository, run by
// the nightly's tick (`afterNightDue`). Without the setting there is no backup, and the report says it is off.
export const BACKUP_STAGING = join(MACHINE_DIR, "backup-staging");
export const BACKUP_LOCK = join(MACHINE_DIR, "backup.lock");
const STATUS = join(LIFE_STATE_DIR, "backup.json");
const inBackupTurn = oneAtATimeAcross(BACKUP_LOCK);

/** The last good snapshot (when, its size, its id) and what went wrong in the last run. */
interface Status {
  bytes?: number;
  error?: string;
  okAt?: string;
  /** A project's files the last staging left out (the manifest's `projectFilesLeftOut`): a warning, never a failure. */
  projectFilesLeftOut?: string[];
  snapshot?: string;
}

export const readBackup = () => readJson<Status>(STATUS);
export const backupSize = (s = readBackup()) =>
  `${((s?.bytes ?? 0) / 1e9).toFixed(1)} GB`;

/** A cloud folder setup offers a copy in: the name he knows it by, its path, and what its volume has free there, where it can be read. */
interface CloudFolder {
  free?: string;
  name: string;
  path: string;
}

/** What the volume holding `path` has free, in the Finder's words (`freeSpaceOf`); none where it can't be read. */
const readFreeAt = (path: string) => {
  try {
    const { bavail, bsize } = statfsSync(path);
    return freeSpaceOf(bavail * bsize);
  } catch {
    // A volume nothing mounts (a drive letter on Windows): no free space to show.
  }
};

/**
 * The cloud folders on this computer, each with the name he knows it by, in the order setup offers them (the first
 * preselected): on the Mac iCloud Drive, then each Google Drive's My Drive, then each OneDrive; on Windows, which has no
 * iCloud Drive, each OneDrive its own variables name, then Google Drive's `My Drive` drive and its mirror under his home.
 * `bun life backup folders` prints them, with what each volume has free (`free`, read here, so no host reads a disk its
 * own way). Its environment and `exists` come in, so a test needs no real drive.
 */
export function cloudFoldersOf(
  home = HOME,
  {
    env = process.env,
    exists = existsSync,
    windows = WINDOWS,
  }: {
    env?: Record<string, string | undefined>;
    exists?: (path: string) => boolean;
    windows?: boolean;
  } = {}
): CloudFolder[] {
  const folders = windows
    ? windowsCloudFolders(home, env)
    : macCloudFolders(home);
  return folders
    .filter((f) => exists(f.path))
    .map((f) => {
      const free = readFreeAt(f.path);
      return free ? { ...f, free } : f;
    });
}

/** The Mac's: iCloud Drive, each Google Drive's My Drive, each OneDrive, under `~/Library/CloudStorage`. */
function macCloudFolders(home: string): { name: string; path: string }[] {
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
  ];
}

/** A folder's own trailing separator, dropped before one of these paths is joined. */
const TRAILING_SEP = /[\\/]+$/;

/** The drive letters Google Drive for desktop mounts its `My Drive` on, `G:` by default: D to Z, each a cheap check. */
const DRIVE_LETTERS = [..."DEFGHIJKLMNOPQRSTUVWXYZ"];

/** Windows': each OneDrive its variables name, then Google Drive's virtual drive and its mirror under his home. */
function windowsCloudFolders(
  home: string,
  env: Record<string, string | undefined>
) {
  const oneDrives = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"]
    .flatMap((name) => (env[name] ? [env[name] as string] : []))
    .filter((path, i, all) => all.indexOf(path) === i);
  // Windows' own separator, whatever system this runs on: these are Windows paths.
  const mine = home.replace(TRAILING_SEP, "");
  return [
    ...oneDrives.map((path) => ({ name: "OneDrive", path })),
    ...DRIVE_LETTERS.map((letter) => ({
      name: "Google Drive",
      path: `${letter}:\\My Drive`,
    })),
    // Google Drive's mirror mode: `My Drive` in his own folder.
    { name: "Google Drive", path: `${mine}\\My Drive` },
  ];
}

/**
 * A new install's `backup` setting: a repository in the folder he picked, its password Life's own secret (`startBackup`
 * mints it), which restic reads from its key file itself (`passwordOf`): no `password` at all, the field an older setting
 * stores its shell command in (a command needs a `sh`, which Windows has none of).
 */
export const backupSettingsOf = (folder: string) => ({
  repository: join(folder, "Life backup", "restic"),
});

/** What restic is told of the password: the file, for a setting Life made; the command an older setting stored, elsewhere. */
export const passwordOf = (target: { password?: string }) =>
  target.password
    ? { RESTIC_PASSWORD_COMMAND: target.password }
    : { RESTIC_PASSWORD_FILE: SECRETS.backupKey };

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
  if (settings().backup) {
    throw new Error("backup: a backup is already set");
  }
  const key = randomBytes(32).toString("base64url");
  writeSecret("backupKey", key);
  setSettings({ backup: backupSettingsOf(dir) });
  recordOwnerChange({
    act: "setting",
    allowedBy: `backup start ${folder}`,
    from: "terminal",
    ref: "backup",
    what: `backup configured at ${repository}`,
  });
  return key;
}

/**
 * Life's `backup` setting as voice needs it, its password read the way restic reads it: from Life's key file for a
 * setting made since (`passwordOf`), else from the command an older one stored (`sh` prints it, so the Mac only). None
 * when no backup is set, or when the password can't be read.
 */
export async function readBackupTarget() {
  // Read afresh: setup's `backup start` writes it in another process.
  const target = settings().backup;
  if (!(target && isOn("backup"))) {
    return;
  }
  const password = await readBackupPassword(target.password);
  return password
    ? { password, repository: expand(target.repository) }
    : undefined;
}

/** The password itself: the key's file (none where it isn't there), or the stored command's output (none where there is no `sh`). */
async function readBackupPassword(command?: string) {
  if (!command) {
    if (!existsSync(SECRETS.backupKey)) {
      return;
    }
    const key = readFileSync(SECRETS.backupKey, { encoding: "utf8" });
    return key.trim() || undefined;
  }
  if (WINDOWS) {
    return;
  }
  const r = await exec(["sh", "-c", command]);
  const password = r.stdout.trim();
  return r.code === 0 ? password || undefined : undefined;
}

/** A repository restic reads from a path on this computer, not a backend (`s3:`, `b2:`, `rest:`…). Pure. */
const isLocalRepository = (repository: string) =>
  repository.startsWith("/") ||
  repository.startsWith("./") ||
  repository.startsWith("../") ||
  !repository.includes(":");

/**
 * `bun life backup check` (Life.app's setup): whether the backup is ready, never on the setting alone (it survives a
 * restore without its key): its password reads, and its repository opens with it (`restic cat config`), or, for a local
 * one the first night has not made yet (`restic init` comes then), its folder is reachable.
 */
export async function isBackupReady(runExec: typeof exec = exec) {
  const target = await readBackupTarget();
  if (!target?.repository) {
    return false;
  }
  const { password, repository } = target;
  if (
    isLocalRepository(repository) &&
    !existsSync(join(repository, "config"))
  ) {
    return (
      existsSync(dirname(repository)) ||
      existsSync(dirname(dirname(repository)))
    );
  }
  const opened = await runExec(["restic", "cat", "config"], {
    env: {
      ...process.env,
      RESTIC_PASSWORD: password,
      RESTIC_REPOSITORY: repository,
    },
    timeout: HOUR,
  });
  return opened.code === 0;
}

/** The nightly report's line, flagged when the last run went wrong or the last snapshot is over 48 h old. */
export function backupLine(now: Date, s = readBackup()) {
  if (!isOn("backup")) {
    return "Backup: off";
  }
  const size = backupSize(s);
  const last = s?.okAt ? `${localTime(s.okAt)}, ${size}` : "none";
  // No good snapshot in the last 48 h.
  const old = !s?.okAt || now.getTime() - Date.parse(s.okAt) > 48 * HOUR;
  const leftOut =
    s?.projectFilesLeftOut &&
    `project files left out: ${s.projectFilesLeftOut.join(", ")}`;
  return `Last backup: ${[last, s?.error, leftOut, old && "OVER 48 H OLD"].filter(Boolean).join(" · ")}`;
}

interface BackupDeps {
  exec?: typeof exec;
  stage?: typeof stage;
}

/** Ensures the restic repository exists (running `restic init` on first run), recording any unexpected error in `missed`. */
async function ensureResticRepo(
  runExec: typeof exec,
  run: (
    cmd: string[]
  ) => Promise<{ code: number; stderr: string; stdout: string }>,
  env: Record<string, string | undefined>,
  missed: string[]
) {
  const there = await runExec(["restic", "cat", "config"], {
    env,
    timeout: HOUR,
  });
  if (isNoResticRepository(there.code, there.stderr)) {
    await run(["restic", "init"]);
  } else if (there.code !== 0) {
    missed.push(`restic cat config: ${there.stderr.trim().slice(-300)}`);
  }
}

/** Runs `restic backup` and qualifies complete (exit-0) snapshots with `complete`; partial exit-3 never qualifies. */
async function snapshotAndQualify(
  runExec: typeof exec,
  run: (
    cmd: string[]
  ) => Promise<{ code: number; stderr: string; stdout: string }>,
  env: Record<string, string | undefined>,
  missed: string[]
) {
  const r = await runExec(
    ["restic", ...resticBackupArgs("life", BACKUP_STAGING)],
    { env, timeout: HOUR }
  );
  const outcome = interpretResticBackup(r.code, r.stderr);
  const parsed = outcome.complete ? parseResticSummary(r.stdout) : undefined;
  if (outcome.error) {
    missed.push(outcome.error);
  } else if (!parsed) {
    missed.push("restic backup: missing snapshot summary");
  }
  if (!parsed) {
    return;
  }
  // Qualify complete snapshots only after exit 0 so partial exit-3 snapshots never displace retention slots.
  const tagged = await run([
    "restic",
    ...resticCompleteTagArgs(parsed.snapshot_id),
  ]);
  return tagged.code === 0 ? parsed : undefined;
}

/**
 * `bun life backup`: stages everything Life holds (`stage`, an export) under a cross-process lock, snapshots it,
 * qualifies complete (exit-0) snapshots with the `complete` tag, and on Sundays forgets, prunes and checks complete
 * Life snapshots only. Partial (exit-3) snapshots are never marked complete and never trigger `forget --prune`.
 */
export function backup(deps: BackupDeps = {}) {
  const target = settings().backup;
  if (!(isOn("backup") && target)) {
    return Promise.resolve(0);
  }
  return inBackupTurn(async () => {
    const runExec = deps.exec ?? exec;
    const runStage = deps.stage ?? stage;
    const env = {
      ...process.env,
      ...passwordOf(target),
      RESTIC_REPOSITORY: expand(target.repository),
    };
    const missed: string[] = [];
    const run = async (cmd: string[]) => {
      const r = await runExec(cmd, { env, timeout: HOUR });
      if (r.code !== 0) {
        const what = cmd.slice(0, 3).join(" ");
        missed.push(`${what}: ${r.stderr.trim().slice(-300)}`);
      }
      return r;
    };
    await ensureResticRepo(runExec, run, env, missed);
    // Last night's hashes, read before its staging goes: a file of the same size and mtime is not hashed again.
    const last = readJson<Manifest>(
      join(BACKUP_STAGING, "manifest.json")
    )?.files;
    rmSync(BACKUP_STAGING, { force: true, recursive: true });
    let leftOut: string[];
    try {
      leftOut = (await runStage(BACKUP_STAGING, undefined, last))
        .projectFilesLeftOut;
    } catch (e) {
      // No snapshot of half a staging: the day's tries go on (the lock is free again soon), the report says why.
      writeJson(STATUS, {
        ...readJson<Status>(STATUS),
        error: `staging: ${(e as Error).message}`,
      });
      console.error(clock().toISOString(), `staging: ${(e as Error).message}`);
      rmSync(BACKUP_STAGING, { force: true, recursive: true });
      return 1;
    }
    const completeSummary = await snapshotAndQualify(runExec, run, env, missed);
    // ponytail: a Sunday the Mac never wakes skips that week's pass; track the last pass if that ever matters.
    if (completeSummary && clock().getDay() === 0) {
      await run(["restic", ...resticForgetArgs("life")]);
      await run(["restic", ...RESTIC_CHECK_ARGS]);
    }
    const status: Status = {
      ...readJson<Status>(STATUS),
      ...(completeSummary && {
        bytes: completeSummary.total_bytes_processed,
        okAt: completeSummary.backup_end ?? clock().toISOString(),
        snapshot: completeSummary.snapshot_id.slice(0, 8),
      }),
      error: missed.join("; ") || undefined,
      projectFilesLeftOut: leftOut.length > 0 ? leftOut : undefined,
    };
    writeJson(STATUS, status);
    // The nightly's launchd log keeps every run's errors; the status only the last.
    console.error(clock().toISOString(), status.error ?? "ok");
    return Number(missed.length > 0);
  });
}
