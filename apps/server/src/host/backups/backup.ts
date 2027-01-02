import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { clock, HOUR, MIN } from "../../core/clock";
import { isThere, readJson, whileBusy, writeJson } from "../../core/files";
import {
  checkHostTakeover,
  isOtherHostActive,
  readActiveHostLease,
  readOrCreateHostId,
  writeActiveHostLease,
} from "../../core/host-lease";
import { STORAGE_CONTROL_DIR } from "../../core/host-update-dir";
import { oneAtATimeAcross } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import {
  behindOtherWork,
  HOME,
  MACHINE_DIR,
  resticBinaryPath,
} from "../../core/platform";
import { exec } from "../../core/proc";
import {
  interpretResticBackup,
  isLocalRepository,
  isNoResticRepository,
  parseResticSummary,
  parseResticTaggedSnapshotId,
  RESTIC_CHECK_ARGS,
  RESTIC_COMPLETE_TAG,
  resticBackupArgs,
  resticCompleteTagArgs,
  resticForgetArgs,
} from "../../core/restic";
import { runWithResticLockRecovery } from "../../core/restic-locks";
import { publishPrivate, SECRETS } from "../../core/secret";
import { expand, setSettings, settings } from "../../core/settings";
import { localTime } from "../../memory/time/zone-store";
import type { BackupStatus } from "../health/backup-status";
import { BACKUP_STATUS, readBackup } from "../health/backup-status";
import { supervisedJob } from "../health/job-status";
import { recordOwnerChange } from "../health/owner-changes";
import {
  KEY_UNSAVED,
  isBackupKeyUnsaved,
  isRecoveryKeyUnconfirmed,
  UNTIL_PAIRED,
  readBackupTarget,
} from "../platform/backup-target";
import { freeSpaceOf } from "../platform/computer-facts";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import { canUseMacStorage } from "../platform/mac-storage";
import type { Manifest } from "./export";
import { stage } from "./export";
import { currentLeasePlatform } from "./move-lease";

// The daily restic snapshot (docs/operations.md, "Backups and exports") to the `backup` setting's repository, run by
// the nightly's tick (`afterNightDue`). Without the setting there is no backup, and the report says it is off.
const BACKUP_STAGING = join(MACHINE_DIR, "backup-staging");
const BACKUP_LOCK = join(MACHINE_DIR, "backup.lock");
const inBackupTurn = oneAtATimeAcross(BACKUP_LOCK);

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

/**
 * Where a phone may start the backup: a folder with no Life backup in it yet; while a key still waits to be saved, only
 * the one that backup is in, for its key to be told again; none once a backup is set and its key saved.
 */
function foldersToOffer<F extends { path: string }>(folders: F[]): F[] {
  const repository = settings().backup?.repository;
  const repositoryIn = (f: F) => backupSettingsOf(resolve(f.path)).repository;
  if (repository === undefined) {
    return folders.filter((f) => !existsSync(repositoryIn(f)));
  }
  return isBackupKeyUnsaved()
    ? folders.filter((f) => repositoryIn(f) === repository)
    : [];
}

/** What restic is told of the password: the file, for a setting Life made; the command an older setting stored, elsewhere. */
const passwordOf = (target: { password?: string }) =>
  typeof target.password === "string" && target.password.length > 0
    ? { RESTIC_PASSWORD_COMMAND: target.password }
    : { RESTIC_PASSWORD_FILE: SECRETS.backupKey };

const parseRecoveryKey = (raw: string): string | undefined =>
  raw.trim() || undefined;

function createOrReadRecoveryKey(): { created: boolean; key: string } {
  const kept = readRecoveryKey();
  if (kept !== undefined) return { created: false, key: kept };
  const minted = randomBytes(32).toString("base64url");
  const key = publishPrivate(
    SECRETS.backupKey,
    minted,
    "create",
    parseRecoveryKey
  );
  return { created: key === minted, key };
}

/** This computer's one recovery key: the one it has, else a new one. A key that can't be read throws, never replaced. */
function recoveryKeyOf(): string {
  return createOrReadRecoveryKey().key;
}

/** The recovery key for a new install, unconfirmed from the start when it is made here. */
function recoveryKeyForNewInstall(): string {
  const { created, key } = createOrReadRecoveryKey();
  if (created) {
    mkdirSync(dirname(KEY_UNSAVED), { recursive: true });
    try {
      writeFileSync(KEY_UNSAVED, "", { flag: "wx" });
    } catch (error) {
      if (
        !(
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "EEXIST"
        )
      ) {
        throw error;
      }
    }
  }
  return key;
}

/**
 * A Mac encrypted from its first launch (`StorageNewLife.swift`) has no recovery key yet. Life.app seals the folder's own
 * key with this one within a minute, and a phone paired later keeps it.
 */
function makeKeyForEncryptedMac(
  isEncrypted = canUseMacStorage() &&
    existsSync(join(STORAGE_CONTROL_DIR, "volume.json"))
): void {
  try {
    if (isEncrypted) recoveryKeyForNewInstall();
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "backup.key-for-mac" });
  }
}

/**
 * `bun life backup start <folder>` (setup's Backups step): a new backup in `folder`, its password the recovery key (`recoveryKeyOf`), printed,
 * and voice's daily snapshot into it too (automatic). Setup shows the key until he says he saved it (`KEY_UNSAVED`).
 */
function startBackup(
  folder: string,
  from: "tap" | "terminal" = "terminal",
  untilPaired = false
): string {
  const dir = resolve(folder);
  const { repository } = backupSettingsOf(dir);
  const isFolder =
    statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true &&
    !existsSync(repository);
  if (!isFolder) {
    throw new Error(`backup: needs a folder with no Life backup in it: ${dir}`);
  }
  if (settings().backup?.repository !== undefined) {
    throw new Error("backup: a backup is already set");
  }
  mkdirSync(MACHINE_DIR, { recursive: true });
  // The key first: one that can't be read leaves no mark behind.
  const key = recoveryKeyOf();
  writeFileSync(KEY_UNSAVED, untilPaired ? UNTIL_PAIRED : "");
  setSettings({ backup: backupSettingsOf(dir) });
  recordOwnerChange({
    act: "setting",
    allowedBy: from === "tap" ? "his tap in his app" : `backup start ${folder}`,
    from,
    ref: "backup",
    what: `backup configured at ${repository}`,
  });
  return key;
}

/** This computer's recovery key, or none: whether anyone keeps it elsewhere or not. */
const readRecoveryKey = (): string | undefined => {
  if (!isThere(SECRETS.backupKey)) return undefined;
  const key = readFileSync(SECRETS.backupKey, "utf-8").trim();
  if (!key) throw new Error("backup: the recovery key file is empty");
  return key;
};

/** The key he hasn't saved yet, for setup's window on this computer alone; refused once he said he saved it. */
function readUnsavedKey(): string {
  if (!isRecoveryKeyUnconfirmed()) {
    throw new Error("backup: no key is waiting to be saved");
  }
  const key = readFileSync(SECRETS.backupKey, "utf-8").trim();
  if (!key) throw new Error("backup: the pending key is empty");
  return key;
}

/** "I saved it": Life never shows the key again. */
const saidKeySaved = (): void => rmSync(KEY_UNSAVED, { force: true });

export function resticExecutor(
  repository: string,
  execute: typeof exec = exec
): typeof exec {
  return (cmd, options) =>
    runWithResticLockRecovery(
      repository,
      cmd.slice(1),
      options?.timeout ?? HOUR,
      (args, timeout) =>
        execute([cmd[0] ?? "restic", ...args], { ...options, timeout })
    );
}

/**
 * `bun life backup check` (Life.app's setup): whether the backup is ready, never on the setting alone (it survives a
 * restore without its key): its password reads, and its repository opens with it (`restic cat config`), or, for a local
 * one the first night has not made yet (`restic init` comes then), its folder is reachable.
 */
async function isBackupReady(runExec: typeof exec = exec): Promise<boolean> {
  const target = await readBackupTarget();
  if (target === undefined || target.repository === "") {
    return false;
  }
  // Setup polls this read-only check even while another process owns the repository.
  return await canOpenBackup(target, runExec, [
    "restic",
    "cat",
    "config",
    ...(isLocalRepository(target.repository) ? ["--no-lock"] : []),
  ]);
}

export async function canOpenBackup(
  { password, repository }: { password: string; repository: string },
  runExec: typeof exec,
  command: string[]
): Promise<boolean> {
  if (
    isLocalRepository(repository) &&
    !existsSync(join(repository, "config"))
  ) {
    return (
      existsSync(dirname(repository)) ||
      existsSync(dirname(dirname(repository)))
    );
  }
  const opened = await runExec(command, {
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
  const okAt = s?.okAt !== undefined && s.okAt !== "" ? s.okAt : undefined;
  const last = okAt !== undefined ? `${localTime(okAt)}, ${size}` : "none";
  // No good snapshot in the last 48 h.
  const isOverdue =
    okAt === undefined || now.getTime() - Date.parse(okAt) > 48 * HOUR;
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
) {
  const there = await runExec(["restic", "cat", "config"], {
    env,
    timeout: HOUR,
  });
  if (there.code === 11)
    return there.stderr.trim().slice(-300) || "repository is locked";
  if (isNoResticRepository(there.code, there.stderr)) {
    await run(["restic", "init"]);
  } else if (there.code !== 0) {
    missed.push(`restic cat config: ${there.stderr.trim().slice(-300)}`);
  }
  return undefined;
}

/** Resolves the bundled restic binary first (packaged macOS/Windows apps), falling back to PATH for checkouts. */
export function resolveResticBinary(
  execDir = dirname(process.execPath)
): string {
  const bundled = resticBinaryPath(execDir);
  return existsSync(bundled) ? bundled : (Bun.which("restic") ?? "restic");
}

/** Runs `restic backup` + `restic tag --add complete --json` and returns the summary with the rewritten snapshot ID. */
/**
 * Runs `restic backup`, verifies the repository (`restic check --read-data-subset=5%`), and only then qualifies an
 * exit-0 snapshot with `complete` so a backup whose check fails is never offered for restore.
 */
export async function runResticBackupAndTag({
  env,
  kind,
  resticBin,
  runExec,
  staging,
}: {
  env: Record<string, string | undefined>;
  kind: "life" | "voice";
  resticBin: string;
  runExec: typeof exec;
  staging: string;
}): Promise<
  | {
      ok: true;
      originalId: string;
      parsed: NonNullable<ReturnType<typeof parseResticSummary>>;
      rewrittenId: string;
    }
  | { error: string; ok: false; verifyError?: string }
> {
  const r = await runExec([resticBin, ...resticBackupArgs(kind, staging)], {
    env,
    timeout: HOUR,
  });
  const outcome = interpretResticBackup(r.code, r.stderr);
  const parsed = outcome.complete ? parseResticSummary(r.stdout) : undefined;
  if (!outcome.complete || !parsed) {
    return {
      error:
        typeof outcome.error === "string" && outcome.error.length > 0
          ? outcome.error
          : "restic backup: missing snapshot summary",
      ok: false,
    };
  }
  const checked = await runExec([resticBin, ...RESTIC_CHECK_ARGS], {
    env,
    timeout: HOUR,
  });
  if (checked.code !== 0) {
    const verifyError =
      checked.stderr.trim().slice(-300) || "restic check failed";
    return {
      error: `restic check --read-data-subset=5%: ${verifyError}`,
      ok: false,
      verifyError,
    };
  }
  const tagged = await runExec(
    [resticBin, ...resticCompleteTagArgs(parsed.snapshot_id), "--json"],
    { env, timeout: HOUR }
  );
  if (tagged.code !== 0) {
    return {
      error: `restic tag failed: ${tagged.stderr.trim().slice(-300)}`,
      ok: false,
    };
  }
  const rewrittenId = parseResticTaggedSnapshotId(
    tagged.stdout,
    parsed.snapshot_id
  );
  return {
    ok: true,
    originalId: parsed.snapshot_id,
    parsed,
    rewrittenId,
  };
}

/** Runs `restic backup`, verifies it, and qualifies verified exit-0 snapshots with `complete`. */
async function snapshotAndQualify(
  runExec: typeof exec,
  run: (
    cmd: string[]
  ) => Promise<{ code: number; stderr: string; stdout: string }>,
  missed: string[],
  { env, staging }: { env: Record<string, string | undefined>; staging: string }
): Promise<{
  summary?: NonNullable<ReturnType<typeof parseResticSummary>>;
  verifyError?: string;
}> {
  const r = await runResticBackupAndTag({
    env,
    kind: "life",
    resticBin: "restic",
    runExec,
    staging,
  });
  if (!r.ok) {
    missed.push(r.error);
    return { verifyError: r.verifyError };
  }
  const snapshotId =
    r.rewrittenId !== r.originalId
      ? r.rewrittenId
      : await findTaggedSnapshotId(r.originalId, run, missed);
  return snapshotId === undefined
    ? {}
    : { summary: { ...r.parsed, snapshot_id: snapshotId } };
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

/** The next backup reuses only hashes. Keep no second working copy between runs. */
async function withStagedBackup(
  staging: string,
  runStage: typeof stage,
  snapshot: () => ReturnType<typeof snapshotAndQualify>
) {
  const manifest = join(staging, "manifest.json");
  const prior = lstatSync(staging, { throwIfNoEntry: false });
  const last =
    prior?.isDirectory() === true &&
    lstatSync(manifest, { throwIfNoEntry: false })?.isFile() === true
      ? readJson<Manifest>(manifest)?.files
      : undefined;
  // Also clears leftovers from an interrupted run. Never descend through a linked root.
  whileBusy(() => rmSync(staging, { force: true, recursive: true }));
  mkdirSync(staging, { mode: 0o700 });
  const root = lstatSync(staging);
  const discard = ["data", "archive", "state", "notes"];
  try {
    let leftOut: string[];
    try {
      leftOut = (await runStage(staging, undefined, last)).projectFilesLeftOut;
    } catch (e) {
      discard.push("manifest.json");
      const error = `staging: ${errorOf(e).error}`;
      try {
        writeJson(BACKUP_STATUS, {
          ...readJson<BackupStatus>(BACKUP_STATUS),
          error,
        });
      } catch {
        // A full disk can prevent recording the very failure being returned.
      }
      return { error };
    }
    return { leftOut, qualified: await snapshot() };
  } finally {
    let hasLeftovers = false;
    for (const name of discard) {
      try {
        whileBusy(() => {
          const now = lstatSync(staging);
          if (
            !now.isDirectory() ||
            now.dev !== root.dev ||
            now.ino !== root.ino
          ) {
            throw new Error("Backup staging changed");
          }
          rmSync(join(staging, name), { force: true, recursive: true });
        });
      } catch {
        // Move depends on the verified snapshot outcome. Retry leftovers at the next locked reset.
        hasLeftovers = true;
      }
    }
    if (hasLeftovers) log("backup.staging-cleanup-failed");
  }
}

/**
 * `bun life backup`: stages everything Life holds (`stage`, an export) under a cross-process lock, snapshots it,
 * qualifies complete (exit-0) snapshots with the `complete` tag, verifies every complete snapshot and on Sundays forgets and prunes complete
 * Life snapshots only. Partial (exit-3) snapshots are never marked complete and never trigger `forget --prune`.
 */
function runBackup(deps: BackupDeps = {}): Promise<BackupResult> {
  const target = settings().backup;
  const repository = target?.repository;
  if (!isOn("backup") || target === undefined || repository === undefined) {
    return Promise.resolve({ state: "off" });
  }
  const expandedRepo = expand(repository);
  if (checkHostTakeover({ repository: expandedRepo }).stopped) {
    return Promise.resolve({
      at: clock().toISOString(),
      error: "Another computer took over Life.",
      state: "failed",
    });
  }
  return inBackupTurn(async () => {
    const started = performance.now();
    const staging = deps.staging ?? BACKUP_STAGING;
    // Nobody waits on the night's backup, unlike a move or a restore.
    const runExec = resticExecutor(
      expandedRepo,
      deps.exec ?? ((cmd, options) => exec(behindOtherWork(cmd), options))
    );
    const runStage = deps.stage ?? stage;
    const env = {
      ...process.env,
      ...passwordOf(target),
      RESTIC_REPOSITORY: expandedRepo,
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
    const contention = await ensureResticRepo(runExec, run, env, missed);
    if (contention !== undefined) {
      const error = `restic cat config: ${contention}`;
      writeJson(BACKUP_STATUS, { ...readBackup(), error });
      return { at: clock().toISOString(), error, state: "failed" };
    }
    const staged = await withStagedBackup(staging, runStage, () =>
      snapshotAndQualify(runExec, run, missed, { env, staging })
    );
    if ("error" in staged) {
      return {
        at: clock().toISOString(),
        error: staged.error,
        state: "failed",
      };
    }
    const { leftOut, qualified } = staged;
    const completeSummary = qualified.summary;
    const hostId = readOrCreateHostId();
    // Re-read active-host.json BEFORE Sunday `forget --prune` so a slow backup never prunes or clobbers a second computer's takeover.
    if (completeSummary && isLocalRepository(expandedRepo)) {
      const currentLease = readActiveHostLease(expandedRepo);
      if (isOtherHostActive(currentLease, hostId)) {
        checkHostTakeover({ repository: expandedRepo });
        return {
          at: clock().toISOString(),
          error: "Another computer took over Life.",
          state: "failed",
        };
      }
    }
    // ponytail: a Sunday the Mac never wakes skips that week's pass; track the last pass if that ever matters.
    if (completeSummary && clock().getDay() === 0) {
      await run(["restic", ...resticForgetArgs("life")]);
    }
    if (completeSummary && isLocalRepository(expandedRepo)) {
      const currentLease = readActiveHostLease(expandedRepo);
      if (!isOtherHostActive(currentLease, hostId)) {
        writeActiveHostLease(expandedRepo, {
          hostId,
          lifeSnapshotId: completeSummary.snapshot_id,
          platform: currentLeasePlatform(),
          state: "active",
          updatedAt: clock().toISOString(),
          version: 1,
        });
      }
    }
    const verification: Pick<
      BackupStatus,
      "verifyError" | "verifiedAt" | "verifiedHostId" | "verifiedSnapshot"
    > = completeSummary
      ? {
          verifiedAt: clock().toISOString(),
          verifiedHostId: hostId,
          verifiedSnapshot: completeSummary.snapshot_id,
          verifyError: undefined,
        }
      : qualified.verifyError !== undefined
        ? { verifyError: qualified.verifyError }
        : {};
    const status: BackupStatus = {
      ...readJson<BackupStatus>(BACKUP_STATUS),
      ...verification,
      ...(completeSummary && {
        bytes: completeSummary.total_bytes_processed,
        okAt: completeSummary.backup_end ?? clock().toISOString(),
        snapshot: completeSummary.snapshot_id.slice(0, 8),
      }),
      error: missed.join("; ") || undefined,
      projectFilesLeftOut: leftOut.length > 0 ? leftOut : undefined,
    };
    writeJson(BACKUP_STATUS, status);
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
      ...(completeSummary && { snapshotId: completeSummary.snapshot_id }),
      state: missed.length > 0 ? "failed" : "ok",
    };
  });
}

type BackupResult =
  | { state: "off" }
  | { state: "ok" | "failed"; at: string; error?: string; snapshotId?: string };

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

export { isLocalRepository } from "../../core/restic";

export {
  BACKUP_LOCK,
  BACKUP_STAGING,
  backup,
  backupLine,
  backupSettingsOf,
  backupSize,
  cloudFoldersOf,
  foldersToOffer,
  isBackupReady,
  makeKeyForEncryptedMac,
  passwordOf,
  readRecoveryKey,
  readUnsavedKey,
  recoveryKeyForNewInstall,
  saidKeySaved,
  startBackup,
};
