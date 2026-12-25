import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock, HOUR } from "../../core/clock";
import { readJson, whileBusy, writeJson } from "../../core/files";
import { pathInside } from "../../core/path-inside";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import { exec } from "../../core/proc";
import { SECRETS, writePrivate } from "../../core/secret";
import { SETTINGS } from "../../core/settings";
import { ARCHIVE } from "../../sources/archive/archived";
import { hostPlatform } from "../platform/host-platform";
import type { VoicePaths } from "../processes/voice";
import {
  stopVoiceServer,
  voicePathsHere,
  voiceStart,
} from "../processes/voice";
import { runVoiceRecordings } from "../processes/voice-recordings-export";
import { isSetUp } from "../setup/init";
import type {
  MoveDeps,
  RestoreFromMoveOptions,
  RestoreFromMoveResult,
} from "./move";
import {
  findLatestCompleteSnapshot,
  locateExportRoot,
  MoveError,
  repositoryPathOf,
  resolveResticBinary,
} from "./move";
import type { LeasePlatform } from "./move-lease";
import {
  clearParkedState,
  currentLeasePlatform,
  isOtherHostActive,
  readActiveHostLease,
  readOrCreateHostId,
  readParkedState,
  writeActiveHostLease,
} from "./move-lease";
import type { ParkedSwapHandle } from "./move-swap";
import { beginParkedSwap } from "./move-swap";
import type { Install } from "./restore";
import { restore } from "./restore";

function rewriteBackupSettingForTarget(
  stateDir: string,
  repository: string
): void {
  const settingsFile = join(
    stateDir,
    pathInside(LIFE_STATE_DIR, SETTINGS) ?? "settings.json"
  );
  const current = readJson<Record<string, unknown>>(settingsFile) ?? {};
  whileBusy(() =>
    writeJson(settingsFile, { ...current, backup: { repository } })
  );
}

function resolveRestoreKey(
  explicitKey: string | undefined,
  stateDir: string
): string | undefined {
  if (typeof explicitKey === "string" && explicitKey.trim().length > 0) {
    return explicitKey.trim();
  }
  const envKey = process.env.LIFE_BACKUP_KEY?.trim();
  if (envKey !== undefined && envKey.length > 0) {
    return envKey;
  }
  const keyRel = pathInside(LIFE_STATE_DIR, SECRETS.backupKey) ?? "backup.key";
  const localKeyPath = join(stateDir, keyRel);
  if (existsSync(localKeyPath)) {
    const kept = readFileSync(localKeyPath, "utf8").trim();
    if (kept.length > 0) {
      return kept;
    }
  }
  return undefined;
}

async function unpackSnapshotToRoot(
  resticBin: string,
  env: Record<string, string | undefined>,
  snapId: string,
  targetDir: string,
  kind: "life" | "voice",
  runExec: typeof exec
): Promise<string> {
  mkdirSync(targetDir, { recursive: true });
  const out = await runExec(
    [resticBin, "restore", snapId, "--target", targetDir],
    { env, timeout: HOUR }
  );
  if (out.code !== 0) {
    throw new MoveError(
      "restore_failed",
      `Failed to unpack ${kind} snapshot: ${out.stderr.trim()}`
    );
  }
  return locateExportRoot(targetDir, kind);
}

async function importVoiceForMove(
  voiceRoot: string,
  voicePaths: VoicePaths,
  swap: ParkedSwapHandle | undefined,
  deps: MoveDeps
): Promise<void> {
  await (deps.stopVoice ? deps.stopVoice() : stopVoiceServer());
  await swap?.parkVoice(voicePaths.support);
  if (deps.voiceImport) {
    await deps.voiceImport(voiceRoot);
    return;
  }
  const imported = await runVoiceRecordings("import", voiceRoot, voicePaths);
  if (imported.code !== 0) {
    throw new MoveError(
      "restore_failed",
      `Voice import failed: ${imported.stderr.trim() || imported.stdout.trim()}`
    );
  }
}

async function verifyRestoreAccess(
  options: RestoreFromMoveOptions,
  hostId: string,
  repository: string,
  install: Install,
  deps: MoveDeps
) {
  const existingLease = readActiveHostLease(repository);
  if (isOtherHostActive(existingLease, hostId) && options.takeover !== true) {
    throw new MoveError(
      "active_elsewhere",
      "Another computer is currently marked active for this Life backup. Park it first, or pass --takeover if that computer is gone.",
      existingLease
    );
  }
  const key = resolveRestoreKey(options.key, install.state);
  if (key === undefined || key.length === 0) {
    throw new MoveError(
      "invalid_key",
      "Recovery key is required to unlock this Life backup."
    );
  }
  const runExec = deps.exec ?? exec;
  const resticBin = deps.resticBin ?? resolveResticBinary();
  const resticEnv = {
    ...process.env,
    RESTIC_PASSWORD: key,
    RESTIC_REPOSITORY: repository,
  };
  const checked = await runExec([resticBin, "cat", "config"], {
    env: resticEnv,
    timeout: HOUR,
  });
  if (checked.code !== 0) {
    throw new MoveError(
      "invalid_key",
      "Could not unlock the Life backup with that recovery key."
    );
  }
  const lifeSnap = await findLatestCompleteSnapshot(
    resticBin,
    resticEnv,
    "life",
    runExec
  );
  if (!lifeSnap) {
    throw new MoveError(
      "no_snapshot",
      "No complete Life backup snapshot was found in that folder."
    );
  }
  const voiceSnap = await findLatestCompleteSnapshot(
    resticBin,
    resticEnv,
    "voice",
    runExec
  );
  return { key, lifeSnap, resticBin, resticEnv, runExec, voiceSnap };
}

async function finalizeRestoredHost(args: {
  deps: MoveDeps;
  hostId: string;
  install: Install;
  key: string;
  lifeSnapId: string;
  machineDir: string;
  platform: LeasePlatform;
  repository: string;
  voicePaths: VoicePaths;
  voiceSnapId: string | undefined;
}): Promise<string> {
  rewriteBackupSettingForTarget(args.install.state, args.repository);
  const keyRel = pathInside(LIFE_STATE_DIR, SECRETS.backupKey) ?? "backup.key";
  writePrivate(join(args.install.state, keyRel), args.key);

  const restoredAt = clock().toISOString();
  clearParkedState(args.machineDir);
  writeActiveHostLease(args.repository, {
    hostId: args.hostId,
    lifeSnapshotId: args.lifeSnapId,
    platform: args.platform,
    state: "active",
    updatedAt: restoredAt,
    version: 1,
    ...(args.voiceSnapId !== undefined
      ? { voiceSnapshotId: args.voiceSnapId }
      : {}),
  });

  if (
    args.voiceSnapId !== undefined &&
    args.deps.startVoiceAfterRestore !== false
  ) {
    if (args.deps.voiceStart) {
      await args.deps.voiceStart();
    } else if (hostPlatform.keepsVoice === "launchd") {
      await voiceStart(args.voicePaths);
    }
  }
  return restoredAt;
}

/**
 * Restores Life (and Voice when present) from a backup repository onto either a fresh computer or a previously
 * parked computer (preserving local secrets & embedded T3 with full sibling rollback on any error).
 */
export async function restoreFromMove(
  options: RestoreFromMoveOptions,
  deps: MoveDeps = {}
): Promise<RestoreFromMoveResult> {
  const machineDir = deps.machineDir ?? MACHINE_DIR;
  const hostId = readOrCreateHostId(machineDir);
  const platform = deps.platform ?? currentLeasePlatform();
  const install: Install = deps.install ?? {
    archive: ARCHIVE,
    data: OWNER_DATA_DIR,
    state: LIFE_STATE_DIR,
  };
  const voicePaths = deps.voicePaths ?? voicePathsHere();
  const repository = repositoryPathOf(options.folder);
  const parked = readParkedState(machineDir);
  if ((deps.isSetUp ?? isSetUp)() && !parked) {
    throw new MoveError(
      "already_active",
      "This computer already has an active Life install. Park it first before restoring another copy."
    );
  }

  const { key, lifeSnap, resticBin, resticEnv, runExec, voiceSnap } =
    await verifyRestoreAccess(options, hostId, repository, install, deps);

  const restoreTmp = mkdtempSync(join(tmpdir(), "life-move-restore-"));
  let swap: ParkedSwapHandle | undefined;
  try {
    const lifeRoot = await unpackSnapshotToRoot(
      resticBin,
      resticEnv,
      lifeSnap.id,
      join(restoreTmp, "life"),
      "life",
      runExec
    );
    const voiceRoot = voiceSnap
      ? await unpackSnapshotToRoot(
          resticBin,
          resticEnv,
          voiceSnap.id,
          join(restoreTmp, "voice"),
          "voice",
          runExec
        )
      : undefined;

    if (parked) {
      swap = await beginParkedSwap(install);
    }
    const restoredLife = await (deps.restore ?? restore)(lifeRoot, install);
    if (voiceRoot !== undefined) {
      await importVoiceForMove(voiceRoot, voicePaths, swap, deps);
    }

    const restoredAt = await finalizeRestoredHost({
      deps,
      hostId,
      install,
      key,
      lifeSnapId: lifeSnap.id,
      machineDir,
      platform,
      repository,
      voicePaths,
      voiceSnapId: voiceSnap?.id,
    });

    return {
      hostId,
      lifeFiles: restoredLife.files,
      lifeSnapshotId: lifeSnap.id,
      preservedLocalSecrets: Boolean(parked),
      repository,
      restoredAt,
      voiceRestored: voiceRoot !== undefined,
      voiceSnapshotId: voiceSnap?.id ?? null,
    };
  } catch (error) {
    swap?.rollback();
    throw error;
  } finally {
    await swap?.dispose();
    rmSync(restoreTmp, { force: true, recursive: true });
  }
}
