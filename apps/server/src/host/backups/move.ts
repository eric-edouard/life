import {
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { clock, SECOND } from "../../core/clock";
import { onceReleased } from "../../core/files";
import { sha256Of } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pathInside } from "../../core/path-inside";
import { LIFE_STATE_DIR, TEST } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import { allowlistEnv, exec } from "../../core/proc";
import { SECRETS } from "../../core/secret";
import {
  expand,
  isBackupOn,
  readSettings,
  SETTINGS,
  settings,
} from "../../core/settings";
import { LOCK as MEMORY_LOCK } from "../../memory/store/memory-lock";
import { SOURCES } from "../../memory/units/sources";
import { MOVE_STAGES } from "../../wire/settings/mac-step-catalog";
import { readBackupTarget } from "../platform/backup-target";
import { hostPlatform } from "../platform/host-platform";
import { voicePathsHere } from "../processes/voice";
import { runVoiceRecordings } from "../processes/voice-recordings-export";
import {
  backup,
  canOpenBackup,
  resolveResticBinary,
  resticExecutor,
  runResticBackupAndTag,
} from "./backup";
import { codeSavesPath, drainCodeSaves } from "./code-saves";
import type {
  MoveDeps,
  PrepareMoveResult,
  ResumeMoveResult,
} from "./move-discovery";
import {
  emitMoveProgress,
  findLatestCompleteSnapshot,
  MEMORY_LOCK_WAIT_MS,
  MoveError,
  quiesceHostWriters,
  readLeaseForClaim,
  restartHostWritersBestEffort,
  waitForMemoryLockFree,
} from "./move-discovery";
import {
  cancelRelayTransferBestEffort,
  collectMoveHandoff,
  snapshotMoveHandoff,
} from "./move-handoff";
import {
  checkHostTakeover,
  clearMoveGate,
  clearParkedState,
  currentLeasePlatform,
  hasParkedMarker,
  isLeaseOwnedElsewhere,
  isOtherHostActive,
  makeMoveStaging,
  readActiveHostLease,
  readOrCreateHostId,
  readParkedState,
  writeActiveHostLease,
  writeMoveGate,
  writeParkedState,
} from "./move-lease";
import { notifyPhoneHostMoving } from "./move-phone-notify";

export { resolveResticBinary } from "./backup";
export type {
  MoveDeps,
  MoveProgressEvent,
  RestoreFromMoveOptions,
  RestoreFromMoveResult,
} from "./move-discovery";
export {
  discoverMoveSources,
  emitMoveProgress,
  findLatestCompleteSnapshot,
  locateExportRoot,
  MAC_MOVE_STOP_JOBS,
  MoveError,
  moveStatus,
  quiesceHostWriters,
  readLeaseForClaim,
  repositoryPathOf,
  restartHostWritersBestEffort,
  stopMacLaunchdWriters,
  waitForSupervisedStop,
} from "./move-discovery";

// Cross-platform (macOS + Windows) backup-backed migration ("Move Life"):
// discoverMoveSources, moveStatus, prepareMove, resumeMove, restoreFromMove.

async function snapshotVoiceIntoRepo(
  resticBin: string,
  env: Record<string, string | undefined>,
  runExec: typeof exec,
  deps: MoveDeps
): Promise<string | null> {
  const at = deps.voicePaths ?? voicePathsHere();
  if (!existsSync(join(at.support, "archive.sqlite"))) {
    return null;
  }
  const staging = makeMoveStaging("voice", deps.machineDir);
  try {
    if (deps.voiceExport) {
      await deps.voiceExport(staging);
    } else {
      const exported = await runVoiceRecordings("export", staging, at);
      if (exported.code !== 0) {
        throw new MoveError(
          "voice_backup_failed",
          `Voice export failed before move: ${exported.stderr.trim() || exported.stdout.trim()}`
        );
      }
    }
    const backed = await runResticBackupAndTag({
      env,
      kind: "voice",
      resticBin,
      runExec,
      staging,
    });
    if (!backed.ok) {
      throw new MoveError("voice_backup_failed", backed.error);
    }
    if (backed.rewrittenId !== backed.originalId) {
      return backed.rewrittenId;
    }
    const latest = await findLatestCompleteSnapshot(
      resticBin,
      env,
      "voice",
      runExec
    );
    return latest?.id ?? backed.originalId;
  } finally {
    rmSync(staging, { force: true, recursive: true });
  }
}

// What the voice server's holding store keeps (voice-server/src/store/holding.ts) is in no backup, and nothing would delete
// it on a parked computer. The archive still waits for it, so wherever Life starts next takes it as lost, and the phones send
// again what they still have. Rename `holding/` and `holding.sqlite*` aside before deleting anything so any failure rolls back cleanly.
async function eraseHeldRecordings(support: string): Promise<void> {
  const holding = join(support, "holding");
  const store = join(support, "holding.sqlite");
  const entries = [holding, store, `${store}-wal`, `${store}-shm`].map(
    (from) => ({ from, to: `${from}.deleting` })
  );
  const hasStore = existsSync(store);
  if (!hasStore && !entries.some(({ to }) => existsSync(to))) {
    return;
  }
  const holdingDeleting = `${holding}.deleting`;
  const renamed: { from: string; to: string }[] = [];
  try {
    try {
      if (hasStore) {
        for (const entry of entries) {
          if (!existsSync(entry.from)) {
            continue;
          }
          if (existsSync(entry.to)) {
            await onceReleased(() =>
              rmSync(entry.to, { force: true, recursive: true })
            );
          }
          await onceReleased(() => renameSync(entry.from, entry.to));
          renamed.push(entry);
        }
      }
      if (existsSync(holdingDeleting)) {
        await onceReleased(() =>
          rmSync(holdingDeleting, { force: true, recursive: true })
        );
      }
    } catch (error) {
      for (const entry of renamed.toReversed()) {
        if (!existsSync(entry.to)) {
          continue;
        }
        try {
          await onceReleased(() => renameSync(entry.to, entry.from));
        } catch (rollbackError) {
          log("run.error", {
            ...errorOf(rollbackError),
            step: "move.holding-rollback",
          });
        }
      }
      throw error;
    }
    for (const { to } of entries.slice(1)) {
      if (existsSync(to)) {
        await onceReleased(() => rmSync(to, { force: true }));
      }
    }
  } catch (error) {
    throw new MoveError(
      "voice_backup_failed",
      `Life couldn't delete the recordings still waiting on this computer: ${errorOf(error).error}`
    );
  }
}

async function verifyPreparePreconditions(
  hostId: string,
  deps: MoveDeps
): Promise<{ password: string; repository: string }> {
  const target = await (deps.readBackupTarget ?? readBackupTarget)();
  if (
    target?.repository === undefined ||
    target.repository.trim().length === 0
  ) {
    throw new MoveError(
      "no_backup",
      "Set up a Life backup first: moving between computers uses your encrypted backup."
    );
  }
  const repository = resolve(expand(target.repository));
  const existingLease = readActiveHostLease(repository);
  if (isOtherHostActive(existingLease, hostId)) {
    throw new MoveError(
      "active_elsewhere",
      "Another computer is currently marked active for this Life backup.",
      existingLease
    );
  }
  const ready = deps.isBackupReady
    ? await deps.isBackupReady()
    : await canOpenBackup(
        { password: target.password, repository },
        resticExecutor(repository, deps.exec),
        [deps.resticBin ?? resolveResticBinary(), "cat", "config"]
      );
  if (!ready) {
    throw new MoveError(
      "backup_not_ready",
      "Your Life backup is not reachable right now. Check your cloud drive and backup key."
    );
  }
  return { password: target.password, repository };
}

function backfillPhotoFingerprintsBestEffort(deps: MoveDeps): void {
  const photosSource = !TEST ? SOURCES.find((s) => s.photos) : undefined;
  const run =
    deps.backfillPhotoFingerprints ??
    (photosSource?.photos
      ? () => photosSource.photos?.backfillFingerprints() ?? 0
      : undefined);
  if (!run) {
    return;
  }
  try {
    run();
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "move.photo-fingerprints" });
  }
}

/**
 * Parks this computer for migration: verifies backup readiness, ensures no other computer is active,
 * writes the crash-safe preparing gate, stops all Life/Voice/bridge writers, waits cleanly if `memory.lock` is held,
 * runs immediate verified Life (+ Voice when present) snapshots, and writes both local `move-parked.json` and
 * `active-host.json` (`state: "parked"`). If snapshotting fails before commit, restarts helpers and leaves host active.
 */
export async function prepareMove(
  deps: MoveDeps = {}
): Promise<PrepareMoveResult> {
  if (!(TEST || deps.stopHelpers || deps.stopVoice)) {
    // It stops the real jobs: refused before the phone is told or the gate is written.
    hostPlatform.launchd.refuseJobChange();
  }
  const machineDir = deps.machineDir ?? MACHINE_DIR;
  const hostId = readOrCreateHostId(machineDir);
  const platform = deps.platform ?? currentLeasePlatform();
  const voicePaths = deps.voicePaths ?? voicePathsHere();
  const { password, repository } = await verifyPreparePreconditions(
    hostId,
    deps
  );

  // Send the opaque zero-PII move-started push BEFORE stopping voice-server so loopback POST /notifications reaches it.
  // If prepareMove later fails and helpers resume, the active host's next GET /host-update without Life-Host-Moving clears the phone state.
  try {
    await (deps.notifyPhoneHostMoving ?? notifyPhoneHostMoving)();
  } catch (error) {
    log("run.error", {
      ...errorOf(error),
      step: "move.notify-phone-host-moving",
    });
  }

  writeMoveGate("preparing", machineDir);
  let committed = false;
  try {
    drainCodeSaves(machineDir);
    emitMoveProgress(deps, 0, "quiescing", MOVE_STAGES.leave[0]);
    await quiesceHostWriters(deps);
    await waitForMemoryLockFree(
      deps.memoryLockPath ?? MEMORY_LOCK,
      deps.memoryLockWaitMs ?? MEMORY_LOCK_WAIT_MS,
      deps.sleep,
      () =>
        emitMoveProgress(
          deps,
          0,
          "waiting_lock",
          "Waiting for memory to finish saving"
        )
    );
    backfillPhotoFingerprintsBestEffort(deps);
    emitMoveProgress(deps, 1, "backup_life", MOVE_STAGES.leave[1]);
    const lifeResult = await (deps.backup ?? backup)();
    if (
      lifeResult.state !== "ok" ||
      lifeResult.snapshotId === undefined ||
      lifeResult.snapshotId.length === 0
    ) {
      throw new MoveError(
        "backup_failed",
        lifeResult.state === "failed"
          ? (lifeResult.error ?? "Life backup failed before move.")
          : "Life backup is turned off."
      );
    }
    const resticBin = deps.resticBin ?? resolveResticBinary();
    const resticEnv = {
      ...process.env,
      RESTIC_PASSWORD: password,
      RESTIC_REPOSITORY: repository,
    };
    emitMoveProgress(deps, 2, "backup_voice", MOVE_STAGES.leave[2]);
    const runExec = resticExecutor(repository, deps.exec);
    const voiceSnapshotId = await snapshotVoiceIntoRepo(
      resticBin,
      resticEnv,
      runExec,
      deps
    );
    const handoff = collectMoveHandoff({
      ...(deps.stateDir !== undefined ? { stateDir: deps.stateDir } : {}),
    });
    emitMoveProgress(deps, 2, "saving_handoff", "Saving move handoff");
    try {
      await snapshotMoveHandoff({
        env: resticEnv,
        machineDir,
        payload: handoff,
        resticBin,
        runExec,
      });
    } catch (error) {
      throw new MoveError(
        "backup_failed",
        error instanceof Error
          ? error.message
          : "Failed to save encrypted move handoff snapshot."
      );
    }
    emitMoveProgress(deps, 3, "parking", MOVE_STAGES.leave[3]);
    const stateDir = deps.stateDir ?? LIFE_STATE_DIR;
    const vaultItemsFile = codeSavesPath(stateDir, "items");
    const vaultItemsField =
      lstatSync(vaultItemsFile, { throwIfNoEntry: false })?.isFile() === true
        ? { vaultItemsSha256: await sha256Of(vaultItemsFile) }
        : {};
    const currentLease = readLeaseForClaim(repository);
    if (isOtherHostActive(currentLease, hostId)) {
      checkHostTakeover({ machineDir, repository });
      throw new MoveError(
        "active_elsewhere",
        "Another computer is currently marked active for this Life backup.",
        currentLease
      );
    }
    const parkedAt = clock().toISOString();
    const voiceField =
      voiceSnapshotId !== null && voiceSnapshotId.length > 0
        ? { voiceSnapshotId }
        : {};
    // Write local parked marker FIRST so a failed cloud lease write never leaves the remote lease parked while this host stays active.
    writeParkedState(
      {
        hostId,
        lifeSnapshotId: lifeResult.snapshotId,
        parkedAt,
        repository,
        version: 1,
        ...vaultItemsField,
        ...voiceField,
      },
      machineDir
    );
    try {
      writeActiveHostLease(repository, {
        hostId,
        lifeSnapshotId: lifeResult.snapshotId,
        parkedAt,
        platform,
        state: "parked",
        updatedAt: parkedAt,
        version: 1,
        ...voiceField,
      });
    } catch (error) {
      clearParkedState(machineDir);
      throw error;
    }
    // Last, once nothing else can fail the move: what waits is only given up by a computer that is parked.
    try {
      await eraseHeldRecordings(voicePaths.support);
    } catch (error) {
      await resumeMove(deps);
      throw error;
    }
    committed = true;
    emitMoveProgress(deps, 4, "done", "Ready to move");
    return {
      hostId,
      lifeSnapshotId: lifeResult.snapshotId,
      parkedAt,
      repository,
      voiceSnapshotId,
    };
  } catch (error) {
    if (!committed) {
      clearMoveGate("preparing", machineDir);
      if (!(error instanceof MoveError && error.code === "active_elsewhere")) {
        await restartHostWritersBestEffort(deps, voicePaths);
      }
    }
    throw error;
  } finally {
    clearMoveGate("preparing", machineDir);
  }
}

export function moveSettingsPath(stateDir: string) {
  return join(
    stateDir,
    pathInside(LIFE_STATE_DIR, SETTINGS) ?? "settings.json"
  );
}

export function backupKeyPath(stateDir: string) {
  return join(
    stateDir,
    pathInside(LIFE_STATE_DIR, SECRETS.backupKey) ?? "backup.key"
  );
}

export function hasLocalKey(path: string): boolean {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return false;
  if (!file.isFile())
    throw new MoveError(
      "restore_failed",
      "Life needs a regular file for backup.key. Move the folder or link aside without deleting it, then try again."
    );
  return true;
}

// A failed unpark can restore a different key even when both snapshot IDs match.
async function canOpenParkedBackup(repository: string, deps: MoveDeps) {
  try {
    const stateDir = deps.stateDir ?? LIFE_STATE_DIR;
    const current = readSettings(moveSettingsPath(stateDir));
    const backup = current.backup;
    const path = backupKeyPath(stateDir);
    if (
      !isBackupOn(current) ||
      backup?.repository === undefined ||
      backup.repository.trim() === "" ||
      (backup.password ?? "") !== "" ||
      resolve(expand(backup.repository)) !== repository ||
      !lstatSync(join(repository, "config")).isFile() ||
      !hasLocalKey(path)
    )
      return false;
    const password = readFileSync(path, "utf8").trim();
    if (password.length === 0) return false;
    const result = await (deps.exec ?? exec)(
      [
        deps.resticBin ?? resolveResticBinary(),
        "--no-cache",
        "--no-lock",
        "cat",
        "config",
      ],
      {
        env: allowlistEnv(["SystemRoot", "WINDIR"], {
          RESTIC_PASSWORD: password,
          RESTIC_REPOSITORY: repository,
        }),
        timeout: 10 * SECOND,
      }
    );
    return result.code === 0 && !result.timedOut;
  } catch {
    return false;
  }
}

/**
 * Unparks this computer if you changed your mind before another computer claimed ownership.
 * Refuses if another computer is now active or parked more recently (must use `restoreFromMove` instead).
 * Best-effort calls `transfer-cancel` on the web relay so earlier move vouchers are invalidated.
 */
export async function resumeMove(
  deps: MoveDeps = {}
): Promise<ResumeMoveResult> {
  const machineDir = deps.machineDir ?? MACHINE_DIR;
  const hostId = readOrCreateHostId(machineDir);
  const platform = deps.platform ?? currentLeasePlatform();
  const rawParked = readParkedState(machineDir);
  let parked = rawParked;
  if (!parked) {
    if (!hasParkedMarker(machineDir)) {
      throw new MoveError(
        "not_parked",
        "This computer is not parked for a move."
      );
    }
    const repo = (() => {
      try {
        return deps.readBackupRepository
          ? deps.readBackupRepository()
          : settings().backup?.repository;
      } catch {
        return undefined;
      }
    })();
    if (repo === undefined || repo.length === 0) {
      throw new MoveError(
        "parked_damaged",
        "This computer’s move file is damaged. Use Move Life back here to restore from your backup."
      );
    }
    parked = {
      hostId,
      parkedAt: "",
      repository: resolve(expand(repo)),
      version: 1,
    };
  }
  const lease = readLeaseForClaim(parked.repository);
  // A restore can claim the lease, then roll back local data if clearing the marker fails.
  const activeHere = lease?.hostId === hostId && lease.state === "active";
  if (
    activeHere &&
    (lease.lifeSnapshotId !== parked.lifeSnapshotId ||
      lease.voiceSnapshotId !== parked.voiceSnapshotId)
  ) {
    throw new MoveError(
      "parked_damaged",
      "This copy doesn’t match the active backup. Restore from the backup to continue."
    );
  }
  if (isLeaseOwnedElsewhere(lease, hostId, rawParked?.parkedAt)) {
    throw new MoveError(
      "active_elsewhere",
      "Your Life was already moved to another computer. Restore from backup instead of resuming this older copy.",
      lease
    );
  }
  if (activeHere && lease.lifeSnapshotId !== undefined) {
    if (!(await canOpenParkedBackup(parked.repository, deps))) {
      throw new MoveError(
        "parked_damaged",
        "Life couldn’t open the backup with the saved key. Check that the backup is available here, then try again or choose Move Life back here and enter your recovery key."
      );
    }
    if (!isDeepStrictEqual(lease, readLeaseForClaim(parked.repository))) {
      throw new MoveError(
        "parked_damaged",
        "The backup changed while Life checked it. Check which computer is active and try again."
      );
    }
  }
  const resumedAt = clock().toISOString();
  // Claim active-host.json BEFORE clearing local parked state so a cloud write failure never unparks into split-brain.
  writeActiveHostLease(parked.repository, {
    hostId,
    ...(parked.lifeSnapshotId !== undefined && parked.lifeSnapshotId.length > 0
      ? { lifeSnapshotId: parked.lifeSnapshotId }
      : {}),
    platform,
    state: "active",
    updatedAt: resumedAt,
    version: 1,
    ...(parked.voiceSnapshotId !== undefined &&
    parked.voiceSnapshotId.length > 0
      ? { voiceSnapshotId: parked.voiceSnapshotId }
      : {}),
  });
  clearParkedState(machineDir);
  await cancelRelayTransferBestEffort({
    ...(deps.askRelay !== undefined ? { askRelay: deps.askRelay } : {}),
    ...(deps.stateDir !== undefined ? { stateDir: deps.stateDir } : {}),
  });
  return { hostId, repository: parked.repository, resumedAt };
}
