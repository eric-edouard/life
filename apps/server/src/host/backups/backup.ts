import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { clock, HOUR, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { oneAtATimeAcross } from "../../core/lock";
import { log } from "../../core/log";
import { isOn } from "../../core/outputs";
import { LIFE_STATE_DIR } from "../../core/paths";
import { HOME, MACHINE_DIR } from "../../core/platform";
import { exec } from "../../core/proc";
import {
  interpretResticBackup,
  isNoResticRepository,
  parseResticSummary,
  parseResticTaggedSnapshotId,
  RESTIC_CHECK_ARGS,
  RESTIC_COMPLETE_TAG,
  resticBackupArgs,
  resticCompleteTagArgs,
  resticForgetArgs,
} from "../../core/restic";
import { SECRETS, writeSecret } from "../../core/secret";
import { expand, setSettings, settings } from "../../core/settings";
import { localTime } from "../../memory/time/zone-store";
import { freeSpaceOf } from "../platform/computer-facts";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import { recordOwnerChange } from "../settings/owner-changes";
import { supervisedJob } from "../watcher/job-status";
import type { Manifest } from "./export";
import { stage } from "./export";

// The daily restic snapshot (docs/operations.md, "Backups and exports") to the `backup` setting's repository, run by
// the nightly's tick (`afterNightDue`). Without the setting there is no backup, and the report says it is off.
const BACKUP_STAGING = join(MACHINE_DIR, "backup-staging");
const BACKUP_LOCK = join(MACHINE_DIR, "backup.lock");
const STATUS = join(LIFE_STATE_DIR, "backup.json");
/** There from the moment a key is minted until he says he saved it (`saidKeySaved`). On this computer only: no export or
 * restore carries it, and a backup made before it, or a key he typed back in, never asks. */
const KEY_UNSAVED = join(MACHINE_DIR, "backup-key-unsaved");
const inBackupTurn = oneAtATimeAcross(BACKUP_LOCK);

/** The last good snapshot (when, its size, its id) and what went wrong in the last run. */
interface Status {
  bytes?: number;
  error?: string;
  okAt?: string;
  /** A project's files the last staging left out (the manifest's `projectFilesLeftOut`): a warning, never a failure. */
  projectFilesLeftOut?: string[];
  snapshot?: string;
  verifiedAt?: string;
  verifiedSnapshot?: string;
  verifyError?: string;
}

const readBackup = () => readJson<Status>(STATUS);
const backupSize = (s = readBackup()): string =>
  `${((s?.bytes ?? 0) / 1e9).toFixed(1)} GB`;

/** A cloud folder setup offers a copy in: the name he knows it by, its path, and what its volume has free there, where it can be read. */
interface CloudFolder {
  free?: string;
  name: string;
  path: string;
}

/** What the volume holding `path` has free, in the Finder's words (`freeSpaceOf`); none where it can't be read. */
const readFreeAt = (path: string): string | undefined => {
  try {
    const { bavail, bsize } = statfsSync(path);
    return freeSpaceOf(bavail * bsize);
  } catch {
    // A volume nothing mounts (a drive letter on Windows): no free space to show.
  }

  return undefined;
};

/**
 * The cloud folders on this computer, each with the name he knows it by, in the order setup offers them (the first
 * preselected): on the Mac iCloud Drive, then each Google Drive's My Drive, then each OneDrive; on Windows, which has no
 * iCloud Drive, each OneDrive its own variables name, then Google Drive's `My Drive` drive and its mirror under his home.
 * `bun life backup folders` prints them, with what each volume has free (`free`, read here, so no host reads a disk its
 * own way). Its environment and `exists` come in, so a test needs no real drive.
 */
function cloudFoldersOf(
  home = HOME,
  {
    env = process.env,
    exists = existsSync,
    windows = hostPlatform.windows,
  }: {
    env?: Record<string, string | undefined>;
    exists?: (path: string) => boolean;
    windows?: boolean;
  } = {}
): CloudFolder[] {
  const folders = hostPlatformFor(windows).cloudFolders(home, env);
  return folders
    .filter((f) => exists(f.path))
    .map((f) => {
      const free = readFreeAt(f.path);
      return Object.assign(
        f,
        typeof free === "string" && free.length > 0 ? { free } : {}
      );
    });
}

/**
 * A new install's `backup` setting: a repository in the folder he picked, its password Life's own secret (`startBackup`
 * mints it), which restic reads from its key file itself (`passwordOf`): no `password` at all, the field an older setting
 * stores its shell command in (a command needs a `sh`, which Windows has none of).
 */
const backupSettingsOf = (folder: string) => ({
  repository: join(folder, "Life backup", "restic"),
});

/** What restic is told of the password: the file, for a setting Life made; the command an older setting stored, elsewhere. */
const passwordOf = (target: { password?: string }) =>
  typeof target.password === "string" && target.password.length > 0
    ? { RESTIC_PASSWORD_COMMAND: target.password }
    : { RESTIC_PASSWORD_FILE: SECRETS.backupKey };

/**
 * `bun life backup start <folder>` (setup's Backups step): a new backup in `folder`, its password minted here and printed,
 * and voice's daily snapshot into it too (automatic). Setup shows the key until he says he saved it (`KEY_UNSAVED`).
 */
function startBackup(folder: string): string {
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
  mkdirSync(MACHINE_DIR, { recursive: true });
  writeFileSync(KEY_UNSAVED, "");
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

/** Whether his backup's key was minted here and he hasn't said he saved it: the one time setup shows it again. */
const isBackupKeyUnsaved = (): boolean =>
  existsSync(KEY_UNSAVED) &&
  settings().backup !== undefined &&
  existsSync(SECRETS.backupKey);

/** The key he hasn't saved yet, for setup's window on this computer alone; refused once he said he saved it. */
function readUnsavedKey(): string {
  if (!isBackupKeyUnsaved()) {
    throw new Error("backup: no key is waiting to be saved");
  }
  return readFileSync(SECRETS.backupKey, "utf-8").trim();
}

/** "I saved it": Life never shows the key again. */
const saidKeySaved = (): void => rmSync(KEY_UNSAVED, { force: true });

/**
 * Life's `backup` setting as voice needs it, its password read the way restic reads it: from Life's key file for a
 * setting made since (`passwordOf`), else from the command an older one stored (`sh` prints it, so the Mac only). None
 * when no backup is set, or when the password can't be read.
 */
async function readBackupTarget() {
  const target = settings().backup;
  return target && isOn("backup")
    ? await readBackupPassword(target.password).then((password) =>
        password
          ? { password, repository: expand(target.repository) }
          : undefined
      )
    : undefined;
}

/** The password itself: the key's file (none where it isn't there), or the stored command's output (none where there is no `sh`). */
async function readBackupPassword(
  command?: string
): Promise<string | undefined> {
  if (!(typeof command === "string" && command.length > 0)) {
    if (!existsSync(SECRETS.backupKey)) {
      return undefined;
    }
    const key = readFileSync(SECRETS.backupKey, { encoding: "utf8" });
    return key.trim() || undefined;
  }
  return await hostPlatform.readBackupPassword(command);
}

/** A repository restic reads from a path on this computer, not a backend (`s3:`, `b2:`, `rest:`…). Pure. */
const isLocalRepository = (repository: string): boolean =>
  repository.startsWith("/") ||
  repository.startsWith("./") ||
  repository.startsWith("../") ||
  /^[A-Za-z]:[\\/]/.test(repository) ||
  repository.startsWith("\\\\") ||
  !repository.includes(":");

/**
 * `bun life backup check` (Life.app's setup): whether the backup is ready, never on the setting alone (it survives a
 * restore without its key): its password reads, and its repository opens with it (`restic cat config`), or, for a local
 * one the first night has not made yet (`restic init` comes then), its folder is reachable.
 */
async function isBackupReady(runExec: typeof exec = exec): Promise<boolean> {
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

/** The nightly report's line, flagged when the last run went wrong or the last snapshot is over 48 h isOverdue. */
function backupLine(now: Date, s = readBackup()): string {
  if (!isOn("backup")) {
    return "Backup: off";
  }
  const size = backupSize(s);
  const last = s?.okAt ? `${localTime(s.okAt)}, ${size}` : "none";
  // No good snapshot in the last 48 h.
  const isOverdue = !s?.okAt || now.getTime() - Date.parse(s.okAt) > 48 * HOUR;
  const leftOut =
    s?.projectFilesLeftOut &&
    `project files left out: ${s.projectFilesLeftOut.join(", ")}`;
  return `Last backup: ${[last, s?.error, leftOut, isOverdue && "OVER 48 H OLD"].filter(Boolean).join(" · ")}`;
}

interface BackupDeps {
  exec?: typeof exec;
  stage?: typeof stage;
  staging?: string;
}

/** Ensures the restic repository exists (running `restic init` on first run), recording any unexpected error in `missed`. */
async function ensureResticRepo(
  runExec: typeof exec,
  run: (
    cmd: string[]
  ) => Promise<{ code: number; stderr: string; stdout: string }>,
  env: Record<string, string | undefined>,
  missed: string[]
): Promise<void> {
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
  missed: string[],
  { env, staging }: { env: Record<string, string | undefined>; staging: string }
) {
  const r = await runExec(["restic", ...resticBackupArgs("life", staging)], {
    env,
    timeout: HOUR,
  });
  const outcome = interpretResticBackup(r.code, r.stderr);
  const parsed = outcome.complete ? parseResticSummary(r.stdout) : undefined;
  if (typeof outcome.error === "string" && outcome.error.length > 0) {
    missed.push(outcome.error);
  } else if (!parsed) {
    missed.push("restic backup: missing snapshot summary");
  }
  return parsed ? await tagCompleteSnapshot(parsed, run, missed) : undefined;
}
/** Whether `entry` is a restic snapshot JSON record rewritten from `originalId`. */
const hasOriginalSnapshotId = (
  entry: unknown,
  originalId: string
): entry is { id: string; original: string } =>
  typeof entry === "object" &&
  entry !== null &&
  "original" in entry &&
  entry.original === originalId &&
  "id" in entry &&
  typeof entry.id === "string" &&
  entry.id.length > 0;

/** Matches a rewritten snapshot record in `restic snapshots --json` by its `original` ID. */
const matchTaggedSnapshotId = (
  stdout: string,
  originalId: string
): string | undefined => {
  try {
    const snapshots: unknown = JSON.parse(stdout);
    const entries: unknown[] = Array.isArray(snapshots) ? snapshots : [];
    const match = entries.find(
      (entry): entry is { id: string; original: string } =>
        hasOriginalSnapshotId(entry, originalId)
    );
    return match?.id;
  } catch {
    return undefined;
  }
};

/** Looks up the rewritten snapshot ID by `original` when an older restic (`< 0.17.3`) omits `new_snapshot_id` from `tag --json`. */
const findTaggedSnapshotId = async (
  originalId: string,
  run: (cmd: string[]) => Promise<{ code: number; stdout: string }>,
  missed: string[]
): Promise<string | undefined> => {
  const listed = await run([
    "restic",
    "snapshots",
    "--json",
    "--host",
    "life",
    "--tag",
    `daily,life,${RESTIC_COMPLETE_TAG}`,
  ]);
  const matched =
    listed.code === 0
      ? matchTaggedSnapshotId(listed.stdout, originalId)
      : undefined;
  if (listed.code === 0 && matched === undefined) {
    missed.push(
      `restic tag: could not find complete snapshot rewritten from ${originalId}`
    );
  }
  return matched;
};

const resolveTaggedSnapshotId = async (
  originalId: string,
  tagStdout: string,
  run: (cmd: string[]) => Promise<{ code: number; stdout: string }>,
  missed: string[]
): Promise<string | undefined> => {
  const parsedId = parseResticTaggedSnapshotId(tagStdout, originalId);
  if (parsedId !== originalId) {
    return parsedId;
  }
  return await findTaggedSnapshotId(originalId, run, missed);
};

/** The snapshot tagged `complete`, under the new ID `restic tag` gives it (the old one is gone). */
const tagCompleteSnapshot = async (
  parsed: NonNullable<ReturnType<typeof parseResticSummary>>,
  run: (cmd: string[]) => Promise<{ code: number; stdout: string }>,
  missed: string[]
) => {
  const tagged = await run([
    "restic",
    ...resticCompleteTagArgs(parsed.snapshot_id),
    "--json",
  ]);
  const snapshotId =
    tagged.code === 0
      ? await resolveTaggedSnapshotId(
          parsed.snapshot_id,
          tagged.stdout,
          run,
          missed
        )
      : undefined;
  return snapshotId === undefined
    ? undefined
    : { ...parsed, snapshot_id: snapshotId };
};

/** Reuses prior hashes and refuses to snapshot any staging that failed partway. */
const stageForBackup = async (
  staging: string,
  runStage: typeof stage
): Promise<{ leftOut: string[] } | { error: string }> => {
  const last = readJson<Manifest>(join(staging, "manifest.json"))?.files;
  rmSync(staging, { force: true, recursive: true });
  try {
    return {
      leftOut: (await runStage(staging, undefined, last)).projectFilesLeftOut,
    };
  } catch (e) {
    const error = `staging: ${(e as Error).message}`;
    writeJson(STATUS, { ...readJson<Status>(STATUS), error });
    rmSync(staging, { force: true, recursive: true });
    return { error };
  }
};

/**
 * `bun life backup`: stages everything Life holds (`stage`, an export) under a cross-process lock, snapshots it,
 * qualifies complete (exit-0) snapshots with the `complete` tag, verifies every complete snapshot and on Sundays forgets and prunes complete
 * Life snapshots only. Partial (exit-3) snapshots are never marked complete and never trigger `forget --prune`.
 */
function runBackup(deps: BackupDeps = {}): Promise<BackupResult> {
  const target = settings().backup;
  if (!(isOn("backup") && target)) {
    return Promise.resolve({ state: "off" });
  }
  return inBackupTurn(async () => {
    const started = performance.now();
    const staging = deps.staging ?? BACKUP_STAGING;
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
    const staged = await stageForBackup(staging, runStage);
    if ("error" in staged) {
      return {
        at: clock().toISOString(),
        error: staged.error,
        state: "failed",
      };
    }
    const { leftOut } = staged;
    const completeSummary = await snapshotAndQualify(runExec, run, missed, {
      env,
      staging,
    });
    // ponytail: a Sunday the Mac never wakes skips that week's pass; track the last pass if that ever matters.
    if (completeSummary && clock().getDay() === 0) {
      await run(["restic", ...resticForgetArgs("life")]);
    }
    const verification = completeSummary
      ? await verifySnapshot(completeSummary.snapshot_id, run)
      : {};
    const status: Status = {
      ...readJson<Status>(STATUS),
      ...verification,
      ...(completeSummary && {
        bytes: completeSummary.total_bytes_processed,
        okAt: completeSummary.backup_end ?? clock().toISOString(),
        snapshot: completeSummary.snapshot_id.slice(0, 8),
      }),
      error: missed.join("; ") || undefined,
      projectFilesLeftOut: leftOut.length > 0 ? leftOut : undefined,
    };
    writeJson(STATUS, status);
    if (missed.length === 0) {
      // A failure is its job's `run.error`.
      log("run.end", {
        ms: Math.round(performance.now() - started),
        step: "backup",
      });
    }
    return {
      at: clock().toISOString(),
      error: status.error,
      state: missed.length > 0 ? "failed" : "ok",
    };
  });
}

type BackupResult =
  | { state: "off" }
  | { state: "ok" | "failed"; at: string; error?: string };

async function verifySnapshot(
  snapshot: string,
  run: (args: string[]) => Promise<{ code: number; stderr: string }>
): Promise<Pick<Status, "verifyError" | "verifiedAt" | "verifiedSnapshot">> {
  const result = await run(["restic", ...RESTIC_CHECK_ARGS]);
  return result.code === 0
    ? {
        verifiedAt: clock().toISOString(),
        verifiedSnapshot: snapshot,
        verifyError: undefined,
      }
    : {
        verifyError: result.stderr.trim().slice(-300) || "restic check failed",
      };
}

const BACKUP_EVERY = 30 * MIN;
const backupJob = supervisedJob({
  every: BACKUP_EVERY,
  failureOf: (result) =>
    result.state === "failed" ? (result.error ?? "backup failed") : undefined,
  isOn: () => isOn("backup") && Boolean(settings().backup),
  name: "backup",
  run: runBackup,
});
async function backup(
  ...args: Parameters<typeof runBackup>
): Promise<BackupResult> {
  return (await backupJob.perform(...args)) ?? { state: "off" };
}

export type { BackupResult };

export {
  BACKUP_LOCK,
  BACKUP_STAGING,
  backup,
  backupLine,
  backupSettingsOf,
  backupSize,
  cloudFoldersOf,
  isBackupKeyUnsaved,
  isBackupReady,
  isLocalRepository,
  passwordOf,
  readBackup,
  readBackupTarget,
  readUnsavedKey,
  saidKeySaved,
  startBackup,
};
