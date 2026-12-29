import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, HOUR } from "../../core/clock";
import { readJson, whileBusy, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pathInside } from "../../core/path-inside";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import { exec } from "../../core/proc";
import { SETTINGS } from "../../core/settings";
import { ARCHIVE } from "../../sources/archive/archived";
import type { BackupStatus } from "../health/backup-status";
import { readBackup } from "../health/backup-status";
import { readBackupTarget } from "../platform/backup-target";
import { hostPlatform } from "../platform/host-platform";
import type { VoicePaths } from "../processes/voice";
import { voicePathsHere, voiceStart } from "../processes/voice";
import { runVoiceRecordings } from "../processes/voice-recordings-export";
import { inBackupTurn } from "./backup";
import type { MoveDeps } from "./move";
import {
  listCompleteSnapshots,
  locateExportRoot,
  MoveError,
  quiesceHostWriters,
  resolveResticBinary,
  restartHostWritersBestEffort,
  waitForMemoryLockFree,
} from "./move";
import { clearMoveGate, writeMoveGate } from "./move-lease";
import { beginMoveSwap } from "./move-swap";
import type { Install } from "./restore";
import { restore } from "./restore";

export interface BackupSnapshotItem {
  hasVoiceSnapshot: boolean;
  id: string;
  isLatest: boolean;
  time: string;
  voiceSnapshotId: string | null;
}

export type BackupSnapshotList = {
  hasBackup: boolean;
  repository: string | null;
  skippedUnverifiedCount: number;
  snapshots: BackupSnapshotItem[];
};

export type RestoreSnapshotResult = {
  lifeFiles: number;
  restored: true;
  restoredAt: string;
  snapshotId: string;
  snapshotTime: string;
  voiceRestored: boolean;
  voiceSnapshotId: string | null;
};

export interface RestoreSnapshotDeps extends MoveDeps {
  afterSwap?: () => Promise<void> | void;
  beforeSwap?: () => Promise<void> | void;
  inBackupTurn?: <T>(fn: () => Promise<T>) => Promise<T>;
  readBackupStatus?: () => BackupStatus | undefined;
}

/** Matches a full 64-char restic snapshot ID against an exact ID or 8-char prefix stored in `backup.json`. */
export const matchesSnapshotId = (
  snapId: string,
  ref: string | undefined
): boolean =>
  typeof ref === "string" &&
  ref.length > 0 &&
  (snapId === ref || snapId.startsWith(ref));

/**
 * True when `backup.json` records a failed 5% verification check on `snapId` (honoring Gap 88 both before and after
 * restic tagging is gated on verification).
 */
export const isSnapshotFailedCheck = (
  snapId: string,
  status: BackupStatus | undefined
): boolean =>
  Boolean(
    status?.verifyError &&
    status.snapshot &&
    matchesSnapshotId(snapId, status.snapshot) &&
    !matchesSnapshotId(snapId, status.verifiedSnapshot)
  );

const matchingVoiceSnapshotOf = (
  lifeTimeMs: number,
  voiceSnapshots: readonly { id: string; time: string }[]
): string | null => {
  for (const v of voiceSnapshots) {
    if (Date.parse(v.time) <= lifeTimeMs) {
      return v.id;
    }
  }
  return null;
};

async function openBackupRepo(deps: RestoreSnapshotDeps) {
  const target = await (deps.readBackupTarget ?? readBackupTarget)();
  if (
    target?.repository === undefined ||
    target.repository.length === 0 ||
    target.password === undefined ||
    target.password.length === 0
  ) {
    return null;
  }
  const resticBin = deps.resticBin ?? resolveResticBinary();
  const runExec = deps.exec ?? exec;
  const env: Record<string, string | undefined> = {
    ...process.env,
    RESTIC_PASSWORD: target.password,
    RESTIC_REPOSITORY: target.repository,
  };
  const checked = await runExec([resticBin, "cat", "config"], {
    env,
    timeout: HOUR,
  });
  if (checked.code !== 0) {
    throw new MoveError(
      "invalid_key",
      "Your computer can't unlock the backup folder. Check your backup key."
    );
  }
  return { env, repository: target.repository, resticBin, runExec };
}

/** Lists verified complete Life snapshots in the configured backup repository, newest first. */
export async function listBackupSnapshots(
  deps: RestoreSnapshotDeps = {}
): Promise<BackupSnapshotList> {
  const opened = await openBackupRepo(deps);
  if (!opened) {
    return {
      hasBackup: false,
      repository: null,
      skippedUnverifiedCount: 0,
      snapshots: [],
    };
  }
  const { env, repository, resticBin, runExec } = opened;
  const [lifeAll, voiceAll] = await Promise.all([
    listCompleteSnapshots(resticBin, env, "life", runExec),
    listCompleteSnapshots(resticBin, env, "voice", runExec),
  ]);
  const status = (deps.readBackupStatus ?? readBackup)();
  let skippedUnverifiedCount = 0;
  const verifiedLife = lifeAll.filter((s) => {
    if (isSnapshotFailedCheck(s.id, status)) {
      skippedUnverifiedCount += 1;
      return false;
    }
    return true;
  });
  return {
    hasBackup: true,
    repository,
    skippedUnverifiedCount,
    snapshots: verifiedLife.map((s, index) => {
      const voiceSnapshotId = matchingVoiceSnapshotOf(
        Date.parse(s.time),
        voiceAll
      );
      return {
        hasVoiceSnapshot: voiceSnapshotId !== null,
        id: s.id,
        isLatest: index === 0,
        time: s.time,
        voiceSnapshotId,
      };
    }),
  };
}

function rewriteBackupRepo(stateDir: string, repository: string): void {
  const settingsFile = join(
    stateDir,
    pathInside(LIFE_STATE_DIR, SETTINGS) ?? "settings.json"
  );
  const current = readJson<Record<string, unknown>>(settingsFile) ?? {};
  whileBusy(() =>
    writeJson(settingsFile, { ...current, backup: { repository } })
  );
}

async function restartVoiceAfterRestore(
  voicePaths: VoicePaths,
  deps: RestoreSnapshotDeps
): Promise<void> {
  if (deps.startVoiceAfterRestore === false) {
    return;
  }
  try {
    if (deps.voiceStart) {
      await deps.voiceStart();
    } else if (hostPlatform.keepsVoice === "launchd") {
      await voiceStart(voicePaths);
    }
  } catch (error) {
    log("run.error", {
      ...errorOf(error),
      step: "backup.restore.voice-start",
    });
  }
}

/**
 * Restores a verified complete Life snapshot (and matching Voice snapshot if present) on the current computer.
 * Strict (his data): requires explicit confirmation, serializes under `inBackupTurn`, refuses unverified snapshots,
 * unpacks and verifies manifest before touching live folders, uses `beginMoveSwap(install, true)` to preserve local
 * secrets and guarantee atomic rollback on failure, and manages `moveGate` + `waitForMemoryLockFree` + voice restart.
 */
export async function restoreBackupSnapshot(
  options: { confirmed: boolean; snapshotId: string },
  deps: RestoreSnapshotDeps = {}
): Promise<RestoreSnapshotResult> {
  if (options.confirmed !== true) {
    throw new MoveError(
      "restore_failed",
      "Explicit confirmation is required before restoring a backup."
    );
  }
  return await (deps.inBackupTurn ?? inBackupTurn)(async () => {
    const opened = await openBackupRepo(deps);
    if (!opened) {
      throw new MoveError(
        "no_snapshot",
        "No backup folder is configured on this computer."
      );
    }
    const { env, repository, resticBin, runExec } = opened;
    const [lifeAll, voiceAll] = await Promise.all([
      listCompleteSnapshots(resticBin, env, "life", runExec),
      listCompleteSnapshots(resticBin, env, "voice", runExec),
    ]);
    const status = (deps.readBackupStatus ?? readBackup)();
    const chosen = lifeAll.find(
      (s) => s.id === options.snapshotId || s.id.startsWith(options.snapshotId)
    );
    if (!chosen || isSnapshotFailedCheck(chosen.id, status)) {
      throw new MoveError(
        "no_snapshot",
        "This backup isn't available or didn't pass verification. Nothing was changed."
      );
    }
    const voiceSnapId = matchingVoiceSnapshotOf(
      Date.parse(chosen.time),
      voiceAll
    );
    const workDir = mkdtempSync(join(tmpdir(), "life-backup-restore-"));
    const machineDir = deps.machineDir ?? MACHINE_DIR;
    const install: Install = deps.install ?? {
      archive: ARCHIVE,
      data: OWNER_DATA_DIR,
      state: LIFE_STATE_DIR,
    };
    const voicePaths = deps.voicePaths ?? voicePathsHere();
    let gateWritten = false;
    let quiesced = false;
    try {
      const lifeDir = join(workDir, "life");
      mkdirSync(lifeDir, { recursive: true });
      const unpackLife = await runExec(
        [resticBin, "restore", chosen.id, "--target", lifeDir],
        { env, timeout: HOUR }
      );
      if (unpackLife.code !== 0) {
        throw new MoveError(
          "restore_failed",
          `Failed to unpack backup snapshot: ${unpackLife.stderr.trim()}`
        );
      }
      const lifeRoot = locateExportRoot(lifeDir, "life");

      let voiceRoot: string | undefined;
      if (voiceSnapId !== null) {
        const voiceDir = join(workDir, "voice");
        mkdirSync(voiceDir, { recursive: true });
        const unpackVoice = await runExec(
          [resticBin, "restore", voiceSnapId, "--target", voiceDir],
          { env, timeout: HOUR }
        );
        if (unpackVoice.code !== 0) {
          throw new MoveError(
            "restore_failed",
            `Failed to unpack voice snapshot: ${unpackVoice.stderr.trim()}`
          );
        }
        voiceRoot = locateExportRoot(voiceDir, "voice");
      }

      writeMoveGate("restoring", machineDir);
      gateWritten = true;
      await quiesceHostWriters(deps);
      quiesced = true;
      await waitForMemoryLockFree(
        deps.memoryLockPath,
        deps.memoryLockWaitMs,
        deps.sleep
      );
      await deps.beforeSwap?.();

      const swap = await beginMoveSwap(install, true);
      let lifeFiles = 0;
      let voiceRestored = false;
      try {
        const summary = await (deps.restore ?? restore)(lifeRoot, install);
        lifeFiles = summary.files;
        if (voiceRoot !== undefined) {
          await swap.parkVoice(voicePaths.support);
          if (deps.voiceImport) {
            await deps.voiceImport(voiceRoot, { replaceBootstrap: false });
          } else {
            const imported = await runVoiceRecordings(
              "import",
              voiceRoot,
              voicePaths,
              []
            );
            if (imported.code !== 0) {
              throw new MoveError(
                "restore_failed",
                `Voice import failed: ${imported.stderr.trim() || imported.stdout.trim()}`
              );
            }
          }
          swap.markVoiceImported();
          voiceRestored = true;
        }
        rewriteBackupRepo(install.state, repository);
        await swap.dispose();
      } catch (error) {
        swap.rollback();
        throw error;
      }
      await deps.afterSwap?.();
      return {
        lifeFiles,
        restored: true,
        restoredAt: clock().toISOString(),
        snapshotId: chosen.id,
        snapshotTime: chosen.time,
        voiceRestored,
        voiceSnapshotId: voiceRestored ? voiceSnapId : null,
      };
    } finally {
      if (gateWritten) {
        clearMoveGate("restoring", machineDir);
      }
      if (quiesced) {
        await restartHostWritersBestEffort(deps, voicePaths);
        await restartVoiceAfterRestore(voicePaths, deps);
      }
      rmSync(workDir, { force: true, recursive: true });
    }
  });
}
