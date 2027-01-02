import { unlinkSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { clock, HOUR } from "../../core/clock";
import { readJson, whileBusy, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import type { exec } from "../../core/proc";
import { writePrivate } from "../../core/secret";
import { ARCHIVE } from "../../sources/archive/archived";
import { MOVE_STAGES } from "../../wire/settings/mac-step-catalog";
import { KEY_UNSAVED } from "../platform/backup-target";
import {
  encryptPathsIfWindowsEncrypted,
  hostPlatform,
} from "../platform/host-platform";
import type { VoicePaths } from "../processes/voice";
import { voicePathsHere, voiceStart } from "../processes/voice";
import { runVoiceRecordings } from "../processes/voice-recordings-export";
import { isSetUp } from "../setup/init";
import { resticExecutor } from "./backup";
import {
  drainCodeSaves,
  beforeCodeRestore,
  mergeCodeSaves,
} from "./code-saves";
import type {
  MoveDeps,
  RestoreFromMoveOptions,
  RestoreFromMoveResult,
} from "./move";
import {
  backupKeyPath,
  moveSettingsPath,
  hasLocalKey,
  emitMoveProgress,
  findLatestCompleteSnapshot,
  locateExportRoot,
  MoveError,
  readLeaseForClaim,
  quiesceHostWriters,
  repositoryPathOf,
  resolveResticBinary,
  restartHostWritersBestEffort,
} from "./move";
import type { ReadHandoff } from "./move-handoff";
import {
  applyMoveHandoff,
  handoffPartsOf,
  readHeldAddress,
  readPairedAppIds,
  relayAddressOf,
  unpackMoveHandoffFromRepo,
} from "./move-handoff";
import type { ActiveHostLease, LeasePlatform } from "./move-lease";
import {
  clearMoveGate,
  clearParkedState,
  currentLeasePlatform,
  hasParkedMarker,
  isOtherHostActive,
  readOrCreateHostId,
  readParkedState,
  writeActiveHostLease,
  writeMoveGate,
  makeMoveStaging,
} from "./move-lease";
import type { MoveReceipt } from "./move-receipt";
import { writeMoveReceipt } from "./move-receipt";
import type { MoveSwapHandle } from "./move-swap";
import { beginMoveSwap } from "./move-swap";
import type { Install } from "./restore";
import { restore } from "./restore";

function rewriteBackupSettingForTarget(
  stateDir: string,
  repository: string
): void {
  const settingsFile = moveSettingsPath(stateDir);
  const current = readJson<Record<string, unknown>>(settingsFile) ?? {};
  whileBusy(() =>
    writeJson(settingsFile, { ...current, backup: { repository } })
  );
}

function resolveRestoreKey(
  explicitKey: string | undefined,
  stateDir: string
): string | undefined {
  const path = backupKeyPath(stateDir);
  const present = hasLocalKey(path);
  if (typeof explicitKey === "string" && explicitKey.trim().length > 0) {
    return explicitKey.trim();
  }
  const envKey = process.env.LIFE_BACKUP_KEY?.trim();
  if (envKey !== undefined && envKey.length > 0) {
    return envKey;
  }
  return present ? readFileSync(path, "utf8").trim() : undefined;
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
  swap: MoveSwapHandle,
  parked: boolean,
  deps: MoveDeps,
  machineDir: string
): Promise<void> {
  await swap.parkVoice(voicePaths.support);
  const replaceBootstrap = !parked;
  if (deps.voiceImport) {
    await deps.voiceImport(voiceRoot, { replaceBootstrap });
    swap.markVoiceImported();
    encryptPathsIfWindowsEncrypted([voicePaths.support], { machineDir });
    return;
  }
  const imported = await runVoiceRecordings(
    "import",
    voiceRoot,
    voicePaths,
    replaceBootstrap ? ["--replace-bootstrap"] : []
  );
  if (imported.code !== 0) {
    throw new MoveError(
      "restore_failed",
      `Voice import failed: ${imported.stderr.trim() || imported.stdout.trim()}`
    );
  }
  swap.markVoiceImported();
  encryptPathsIfWindowsEncrypted([voicePaths.support], { machineDir });
}

async function verifyRestoreAccess(
  options: RestoreFromMoveOptions,
  hostId: string,
  repository: string,
  install: Install,
  deps: MoveDeps
) {
  const existingLease = readLeaseForClaim(repository);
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
  const runExec = resticExecutor(repository, deps.exec);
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
  return {
    existingLease,
    key,
    lifeSnap,
    resticBin,
    resticEnv,
    runExec,
    voiceSnap,
  };
}

function commitRestoredHost(args: {
  existingLease: ActiveHostLease | undefined;
  hostId: string;
  install: Install;
  key: string;
  lifeSnapId: string;
  machineDir: string;
  platform: LeasePlatform;
  repository: string;
  voiceSnapId: string | undefined;
}): string {
  rewriteBackupSettingForTarget(args.install.state, args.repository);
  const path = backupKeyPath(args.install.state);
  const previous = hasLocalKey(path) ? readFileSync(path) : undefined;
  if (
    !isDeepStrictEqual(readLeaseForClaim(args.repository), args.existingLease)
  ) {
    throw new MoveError(
      "restore_failed",
      "The backup changed during the move. Check which computer is active and try again."
    );
  }
  // The outer swap preserves secrets, so it cannot undo this replacement.
  writePrivate(path, args.key);
  try {
    const restoredAt = clock().toISOString();
    // Claim active-host.json BEFORE clearing local parked state so a cloud write failure never unparks without the lease.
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
    try {
      clearParkedState(args.machineDir);
    } catch {
      throw new MoveError(
        "restore_failed",
        "Life couldn’t finish the move on this computer. Choose Move Life back here and enter your recovery key again."
      );
    }
    return restoredAt;
  } catch (error) {
    try {
      whileBusy(() => {
        if (previous !== undefined) {
          writePrivate(path, previous);
          return;
        }
        try {
          unlinkSync(path);
        } catch (cause) {
          if (
            cause instanceof Error &&
            "code" in cause &&
            cause.code === "ENOENT"
          )
            return;
          throw cause;
        }
      });
    } catch (rollback) {
      throw new AggregateError(
        [error, rollback],
        "Move failed and the previous backup key could not be restored.",
        { cause: rollback }
      );
    }
    throw error;
  }
}

async function startVoiceBestEffort(
  voicePaths: VoicePaths,
  deps: MoveDeps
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
    log("run.error", { ...errorOf(error), step: "move.restore.voice-start" });
  }
}

/** What this computer had before the move. A broken file held nothing that worked. */
function readHadBefore(stateDir: string): MoveReceipt["had"] {
  const { address } = readHeldAddress(stateDir);
  try {
    return { address, apps: readPairedAppIds(stateDir) };
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "move.restore.receipt" });
    return { address, apps: [] };
  }
}

/**
 * Applies what the backup carried and keeps the receipt of it. Written before as if every part had failed, so a restore
 * cut in between never says it worked. The restore stands whatever happens here.
 */
function applyHandoffAndKeepReceipt(
  handoff: ReadHandoff,
  o: {
    machineDir: string;
    restoredAt: string;
    stateDir: string;
    voice: boolean;
  }
): void {
  const payload = handoff.state === "read" ? handoff.payload : undefined;
  const receipt: MoveReceipt = {
    ...(payload?.relayTransfer && {
      address: relayAddressOf(payload.relayTransfer),
    }),
    failed: payload ? handoffPartsOf(payload) : [],
    had: readHadBefore(o.stateDir),
    handoff: handoff.state,
    restoredAt: o.restoredAt,
    ...(payload?.used && { used: payload.used }),
    version: 1,
    voice: o.voice,
  };
  try {
    writeMoveReceipt(receipt, o.machineDir);
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "move.restore.receipt" });
  }
  if (!payload) {
    return;
  }
  const { failed } = applyMoveHandoff(payload, { stateDir: o.stateDir });
  try {
    writeMoveReceipt({ ...receipt, failed }, o.machineDir);
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "move.restore.receipt" });
  }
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
  const parkedState = readParkedState(machineDir);
  const parked = parkedState !== undefined || hasParkedMarker(machineDir);
  if ((deps.isSetUp ?? isSetUp)() && !parked) {
    throw new MoveError(
      "already_active",
      "This computer already has an active Life install. Park it first before restoring another copy."
    );
  }

  emitMoveProgress(deps, 0, "verifying", MOVE_STAGES.arrive[0]);
  const {
    existingLease,
    key,
    lifeSnap,
    resticBin,
    resticEnv,
    runExec,
    voiceSnap,
  } = await verifyRestoreAccess(options, hostId, repository, install, deps);

  const restoreTmp = makeMoveStaging("restore", machineDir);
  let swap: MoveSwapHandle | undefined;
  let shouldDispose = true;
  let restoredLifeFiles = 0;
  let voiceRoot: string | undefined;
  let restoredAt = "";
  // Nothing about the handoff may stop the restore.
  const handoff = await unpackMoveHandoffFromRepo({
    env: resticEnv,
    machineDir,
    resticBin,
    runExec,
  }).catch((error: unknown): ReadHandoff => {
    log("run.error", { ...errorOf(error), step: "move.restore.handoff" });
    return { state: "unreadable" };
  });

  writeMoveGate("restoring", machineDir);
  try {
    drainCodeSaves(machineDir);
    emitMoveProgress(deps, 1, "unpacking_life", "Unpacking memory and archive");
    const lifeRoot = await unpackSnapshotToRoot(
      resticBin,
      resticEnv,
      lifeSnap.id,
      join(restoreTmp, "life"),
      "life",
      runExec
    );
    if (voiceSnap) {
      emitMoveProgress(
        deps,
        1,
        "unpacking_voice",
        "Unpacking voice recordings"
      );
      voiceRoot = await unpackSnapshotToRoot(
        resticBin,
        resticEnv,
        voiceSnap.id,
        join(restoreTmp, "voice"),
        "voice",
        runExec
      );
    }

    emitMoveProgress(deps, 1, "restoring_life", MOVE_STAGES.arrive[1]);
    await quiesceHostWriters(deps);
    const localItems = beforeCodeRestore(
      install.state,
      lifeRoot,
      parked,
      "items",
      parkedState?.vaultItemsSha256
    );
    const localSaves = beforeCodeRestore(install.state, lifeRoot, parked);
    swap = await beginMoveSwap(install, Boolean(parked));
    const restoreFn = deps.restore ?? restore;
    const restoredLife =
      voiceRoot === undefined
        ? await restoreFn(lifeRoot, install)
        : await restoreFn(lifeRoot, install, {
            voiceArchivePath: join(voiceRoot, "archive.sqlite"),
          });
    mergeCodeSaves(install.state, localSaves);
    mergeCodeSaves(install.state, localItems, "items");
    restoredLifeFiles = restoredLife.files;
    if (voiceRoot !== undefined) {
      emitMoveProgress(deps, 2, "importing_voice", MOVE_STAGES.arrive[2]);
      await importVoiceForMove(
        voiceRoot,
        voicePaths,
        swap,
        Boolean(parked),
        deps,
        machineDir
      );
    }

    emitMoveProgress(deps, 3, "committing", MOVE_STAGES.arrive[3]);
    restoredAt = commitRestoredHost({
      existingLease,
      hostId,
      install,
      key,
      lifeSnapId: lifeSnap.id,
      machineDir,
      platform,
      repository,
      voiceSnapId: voiceSnap?.id,
    });
  } catch (error) {
    shouldDispose = false;
    swap?.rollback();
    shouldDispose = true;
    clearMoveGate("restoring", machineDir);
    if (!parked) {
      await restartHostWritersBestEffort(deps, voicePaths);
    }
    throw error;
  } finally {
    if (shouldDispose) {
      await swap?.dispose();
    }
    clearMoveGate("restoring", machineDir);
    rmSync(restoreTmp, { force: true, recursive: true });
  }

  // The key that opened this backup is kept somewhere already, whatever this computer's own first key still waited for.
  whileBusy(() =>
    rmSync(join(machineDir, basename(KEY_UNSAVED)), { force: true })
  );
  // Post-commit: apply encrypted move-only handoff (non-phone OAuth grants, OpenRouter key, relay transfer voucher).
  applyHandoffAndKeepReceipt(handoff, {
    machineDir,
    restoredAt,
    stateDir: install.state,
    voice: voiceRoot !== undefined,
  });

  // Post-commit: start Voice outside the rollback try/catch so a launch hiccup never reverts committed data.
  if (voiceRoot !== undefined) {
    await startVoiceBestEffort(voicePaths, deps);
  }
  emitMoveProgress(deps, 4, "done", "Life restored");

  return {
    hostId,
    lifeFiles: restoredLifeFiles,
    lifeSnapshotId: lifeSnap.id,
    preservedLocalSecrets: Boolean(parked),
    repository,
    restoredAt,
    voiceRestored: voiceRoot !== undefined,
    voiceSnapshotId: voiceSnap?.id ?? null,
  };
}
