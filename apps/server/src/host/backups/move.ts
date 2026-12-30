import {
  existsSync,
  lstatSync,
  readFileSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { MacRequest, RelayAnswer } from "@life/web-relay/wire";
import { z } from "zod";

import { clock, HOUR, MIN, SECOND } from "../../core/clock";
import { onceReleased, readJson, whileBusy } from "../../core/files";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { held } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pathInside } from "../../core/path-inside";
import { LIFE_STATE_DIR, TEST } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import { allowlistEnv, exec } from "../../core/proc";
import { RESTIC_COMPLETE_TAG } from "../../core/restic";
import { SECRETS } from "../../core/secret";
import {
  expand,
  settings,
  SETTINGS,
  readSettings,
  isBackupOn,
} from "../../core/settings";
import { LOCK as MEMORY_LOCK } from "../../memory/store/memory-lock";
import { SOURCES } from "../../memory/units/sources";
import { MOVE_STAGES } from "../../wire/settings/mac-step-catalog";
import {
  HOMESERVER_YAML,
  inBridgeTurn,
  restartBridges,
  stopBridges,
} from "../bridges/bridges";
import { readBackupTarget } from "../platform/backup-target";
import { hostPlatform } from "../platform/host-platform";
import type { VoicePaths } from "../processes/voice";
import {
  isVoiceAnswering,
  VOICE_CHILDREN,
  voicePathsHere,
  voiceStart,
} from "../processes/voice";
import { runVoiceRecordings } from "../processes/voice-recordings-export";
import { isSetUp } from "../setup/init";
import {
  backup,
  backupSettingsOf,
  cloudFoldersOf,
  canOpenBackup,
  resticExecutor,
  resolveResticBinary,
  runResticBackupAndTag,
} from "./backup";
import { drainCodeSaves } from "./code-saves";
import {
  cancelRelayTransferBestEffort,
  collectMoveHandoff,
  snapshotMoveHandoff,
} from "./move-handoff";
import type { LeasePlatform, ParkedState } from "./move-lease";
import {
  ActiveHostLease,
  leasePathOf,
  clearMoveGate,
  clearParkedState,
  currentLeasePlatform,
  hasParkedMarker,
  isLeaseOwnedElsewhere,
  isOtherHostActive,
  readActiveHostLease,
  readExistingHostId,
  readOrCreateHostId,
  readParkedState,
  writeActiveHostLease,
  writeMoveGate,
  writeParkedState,
} from "./move-lease";
import { notifyPhoneHostMoving } from "./move-phone-notify";
import type { Install, restore } from "./restore";

export { resolveResticBinary } from "./backup";

// Cross-platform (macOS + Windows) backup-backed migration ("Move Life"):
// discoverMoveSources, moveStatus, prepareMove, resumeMove, restoreFromMove.

export type MoveErrorCode =
  | "active_elsewhere"
  | "already_active"
  | "backup_failed"
  | "backup_not_ready"
  | "invalid_key"
  | "no_backup"
  | "no_snapshot"
  | "not_parked"
  | "parked_damaged"
  | "restore_failed"
  | "voice_backup_failed";

export class MoveError extends Error {
  readonly code: MoveErrorCode;
  readonly lease?: ActiveHostLease;

  constructor(code: MoveErrorCode, message: string, lease?: ActiveHostLease) {
    super(message);
    this.name = "MoveError";
    this.code = code;
    this.lease = lease;
  }
}

/** Discovery tolerates a broken lease. A claim must distinguish it from a missing one. */
export function readLeaseForClaim(
  repository: string
): ActiveHostLease | undefined {
  const path = leasePathOf(repository);
  let lease: ActiveHostLease | undefined;
  try {
    whileBusy(() => {
      const file = lstatSync(path, { throwIfNoEntry: false });
      if (!file) return;
      if (!file.isFile()) throw new Error("Invalid lease file");
      lease = ActiveHostLease.parse(JSON.parse(readFileSync(path, "utf8")));
    });
  } catch {
    throw new MoveError(
      "restore_failed",
      "Life couldn’t verify which computer is active. Check that the backup folder has finished syncing and try again."
    );
  }
  return lease;
}

export interface DiscoveredMoveSource {
  activeHost: ActiveHostLease | null;
  isActiveHere?: true;
  folder: string;
  hasConfig: boolean;
  name: string;
  repository: string;
}

export interface MoveStatus {
  activeElsewhere: boolean;
  backupRepository: string | null;
  hasBackup: boolean;
  hostId: string;
  parked: ParkedState | null;
  platform: LeasePlatform;
  remoteActiveHost: ActiveHostLease | null;
  started: boolean;
}

export interface PrepareMoveResult {
  hostId: string;
  lifeSnapshotId: string;
  parkedAt: string;
  repository: string;
  voiceSnapshotId: string | null;
}

export interface ResumeMoveResult {
  hostId: string;
  repository: string;
  resumedAt: string;
}

export interface RestoreFromMoveOptions {
  folder: string;
  key?: string;
  takeover?: boolean;
}

export interface RestoreFromMoveResult {
  hostId: string;
  lifeFiles: number;
  lifeSnapshotId: string;
  preservedLocalSecrets: boolean;
  repository: string;
  restoredAt: string;
  voiceRestored: boolean;
  voiceSnapshotId: string | null;
}

export interface MoveProgressEvent {
  label: string;
  phase: string;
  stage: number;
  type: "progress";
}

export function emitMoveProgress(
  deps: Pick<MoveDeps, "onProgress">,
  stage: number,
  phase: string,
  label: string
): void {
  deps.onProgress?.({ label, phase, stage, type: "progress" });
}

export interface MoveDeps {
  askRelay?: (request: MacRequest) => Promise<RelayAnswer>;
  backfillPhotoFingerprints?: () => number;
  backup?: typeof backup;
  cloudFolders?: typeof cloudFoldersOf;
  exec?: typeof exec;
  install?: Install;
  isBackupReady?: () => Promise<boolean>;
  isSetUp?: () => boolean;
  machineDir?: string;
  memoryLockPath?: string;
  memoryLockWaitMs?: number;
  notifyPhoneHostMoving?: () => Promise<boolean>;
  onProgress?: (event: MoveProgressEvent) => void;
  platform?: LeasePlatform;
  readBackupRepository?: () => string | undefined;
  readBackupTarget?: typeof readBackupTarget;
  restartHelpers?: () => Promise<void>;
  resticBin?: string;
  restore?: typeof restore;
  sleep?: (ms: number) => Promise<void>;
  startVoiceAfterRestore?: boolean;
  stateDir?: string;
  stopHelpers?: () => Promise<void>;
  stopVoice?: () => Promise<void>;
  voiceExport?: (stagingDir: string) => Promise<void>;
  voiceImport?: (
    stagedDir: string,
    opts?: { replaceBootstrap?: boolean }
  ) => Promise<void>;
  voicePaths?: VoicePaths;
  voiceStart?: () => Promise<void>;
}

interface ResticSnapshotEntry {
  id: string;
  original?: string;
  time: string;
}

const ResticSnapshotList = z.array(
  z.object({
    id: z.string(),
    original: z.string().optional(),
    time: z.string(),
  })
);

/** Resolves a cloud folder (`iCloud Drive`, `OneDrive`, …) or direct `restic` directory to the restic repository path. */
export function repositoryPathOf(folderOrRepo: string): string {
  const dir = resolve(expand(folderOrRepo));
  if (existsSync(join(dir, "config")) || basename(dir) === "restic") {
    return dir;
  }
  const directLifeBackup = join(dir, "restic");
  if (existsSync(join(directLifeBackup, "config"))) {
    return directLifeBackup;
  }
  return backupSettingsOf(dir).repository;
}

/** Scans cloud folders and optional custom paths for existing Life restic repositories and their non-PII leases. */
export function discoverMoveSources(
  extraFolders: readonly string[] = [],
  deps: Pick<MoveDeps, "cloudFolders" | "machineDir"> = {}
): DiscoveredMoveSource[] {
  const candidates = [
    ...(deps.cloudFolders ?? cloudFoldersOf)().map((cf) => ({
      folder: resolve(cf.path),
      name: cf.name,
      repository: backupSettingsOf(resolve(cf.path)).repository,
    })),
    ...extraFolders.map((extra) => {
      const folder = resolve(expand(extra));
      return {
        folder,
        name: basename(folder) || folder,
        repository: repositoryPathOf(folder),
      };
    }),
  ];
  const seen = new Set<string>();
  const hostId = readExistingHostId(deps.machineDir);
  const found: DiscoveredMoveSource[] = [];
  for (const c of candidates) {
    if (seen.has(c.repository)) {
      continue;
    }
    seen.add(c.repository);
    const hasConfig = existsSync(join(c.repository, "config"));
    const activeHost = readActiveHostLease(c.repository) ?? null;
    if (hasConfig || activeHost !== null) {
      found.push({
        activeHost,
        ...(activeHost?.state === "active" && activeHost.hostId === hostId
          ? { isActiveHere: true as const }
          : {}),
        folder: c.folder,
        hasConfig,
        name: c.name,
        repository: c.repository,
      });
    }
  }
  return found;
}

/** Returns machine-readable move status for this computer (used by CLI, Mac app, and Windows host). */
export function moveStatus(
  deps: Pick<MoveDeps, "isSetUp" | "machineDir" | "platform"> = {}
): MoveStatus {
  const machineDir = deps.machineDir ?? MACHINE_DIR;
  const hostId = readOrCreateHostId(machineDir);
  const platform = deps.platform ?? currentLeasePlatform();
  const parked = readParkedState(machineDir) ?? null;
  const configuredRepo = settings().backup?.repository;
  const backupRepository =
    configuredRepo !== undefined
      ? resolve(expand(configuredRepo))
      : (parked?.repository ?? null);
  const remoteActiveHost =
    backupRepository !== null
      ? (readActiveHostLease(backupRepository) ?? null)
      : null;
  return {
    activeElsewhere: isOtherHostActive(remoteActiveHost ?? undefined, hostId),
    backupRepository,
    hasBackup: configuredRepo !== undefined,
    hostId,
    parked,
    platform,
    remoteActiveHost,
    started: (deps.isSetUp ?? isSetUp)(),
  };
}

/** Finds the shallowest valid export root (`manifest.json`) inside a restored restic tree, rejecting missing or ambiguous matches. */
export function locateExportRoot(dir: string, kind: "life" | "voice"): string {
  const matches: { depth: number; root: string }[] = [];
  const walk = (current: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name === "manifest.json") {
        const parsed = readJson<Record<string, unknown>>(full);
        const valid =
          kind === "life"
            ? parsed?.format === 1 &&
              existsSync(join(current, "data")) &&
              existsSync(join(current, "state"))
            : parsed?.format === 1 &&
              existsSync(join(current, "archive.sqlite"));
        if (valid) {
          matches.push({ depth, root: current });
        }
      }
    }
  };
  walk(dir, 0);
  matches.sort((a, b) => a.depth - b.depth);
  const [shallowest, second] = matches;
  if (!shallowest) {
    throw new MoveError(
      "restore_failed",
      `Restored ${kind} snapshot does not contain a valid manifest.json`
    );
  }
  if (second && second.depth === shallowest.depth) {
    throw new MoveError(
      "restore_failed",
      `Restored ${kind} snapshot contains multiple ambiguous ${kind} export roots`
    );
  }
  return shallowest.root;
}

const parseResticSnapshots = (stdout: string): ResticSnapshotEntry[] => {
  try {
    const parsed = ResticSnapshotList.safeParse(JSON.parse(stdout));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
};

export async function findLatestCompleteSnapshot(
  resticBin: string,
  env: Record<string, string | undefined>,
  component: "life" | "voice",
  runExec: typeof exec
): Promise<ResticSnapshotEntry | undefined> {
  const listed = await runExec(
    [
      resticBin,
      "snapshots",
      "--json",
      "--host",
      component,
      "--tag",
      `daily,${component},${RESTIC_COMPLETE_TAG}`,
    ],
    { env, timeout: HOUR }
  );
  if (listed.code !== 0) {
    return undefined;
  }
  const snapshots = parseResticSnapshots(listed.stdout);
  snapshots.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  return snapshots[0];
}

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
  const staging = mkdtempSync(join(tmpdir(), "life-move-voice-stage-"));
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
// again what they still have. The folder goes first: the store's file is what says the folder is Life's.
async function eraseHeldRecordings(support: string): Promise<void> {
  const store = join(support, "holding.sqlite");
  if (!existsSync(store)) {
    return;
  }
  try {
    for (const path of [
      join(support, "holding"),
      `${store}-wal`,
      `${store}-shm`,
      store,
    ]) {
      await onceReleased(() => rmSync(path, { force: true, recursive: true }));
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

/** macOS launchd jobs stopped during move prepare/restore (`com.ericedouard.life.<job>`). */
export const MAC_MOVE_STOP_JOBS = [
  "bridges",
  ...VOICE_CHILDREN.map((c) => `voice-${c}`),
  "ota",
] as const;

const MEMORY_LOCK_WAIT_MS = 60 * SECOND;
const MEMORY_LOCK_BACKOFF_INITIAL_MS = 250;
const MEMORY_LOCK_BACKOFF_MAX_MS = 2 * SECOND;

/** Stops all macOS launchd writers (`bridges`, every voice child, and `ota`) so zero writes land during snapshot/swap. */
export async function stopMacLaunchdWriters(
  stopJob: (job: string) => Promise<void> = hostPlatform.launchd.stopRunning
): Promise<void> {
  const errors: unknown[] = [];
  for (const job of MAC_MOVE_STOP_JOBS) {
    try {
      await (job === "bridges" && stopJob === hostPlatform.launchd.stopRunning
        ? stopBridges()
        : stopJob(job));
    } catch (error) {
      errors.push(error);
      log("run.error", { ...errorOf(error), job, step: "move.quiesce-job" });
    }
  }
  if (errors.length > 0) {
    throw new MoveError(
      "backup_failed",
      `Failed to stop background Life services before moving: ${errors
        .map((e) => (e instanceof Error ? e.message : String(e)))
        .join("; ")}`
    );
  }
}

/** Quiesces every Life/Voice/bridge writer before snapshot or swap (on Windows the supervisor stops its children for the move gate). */
export async function quiesceHostWriters(deps: MoveDeps = {}): Promise<void> {
  if (deps.stopHelpers) {
    await deps.stopHelpers();
    if (deps.stopVoice) {
      await deps.stopVoice();
    }
    return;
  }
  if (deps.stopVoice) {
    await deps.stopVoice();
    return;
  }
  if (TEST) {
    return;
  }
  await (hostPlatform.keepsVoice === "launchd"
    ? stopMacLaunchdWriters()
    : waitForSupervisedStop());
}

// The Windows supervisor looks at the move gate once a minute.
const SUPERVISED_STOP_WAIT_MS = 3 * MIN;

/**
 * Waits until the Windows supervisor has stopped its children for the move gate, all in one look: until then the voice
 * server takes uploads no backup would have. From the setup page they are stopped already.
 */
export async function waitForSupervisedStop(
  isAnswering: () => Promise<boolean> = isVoiceAnswering,
  sleep: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms)
): Promise<void> {
  for (let waited = 0; await isAnswering(); waited += SECOND) {
    if (waited >= SUPERVISED_STOP_WAIT_MS) {
      throw new MoveError(
        "backup_failed",
        "Life is still taking in recordings, so nothing was moved. Quit Life from its tray icon and try again."
      );
    }
    await sleep(SECOND);
  }
}

export async function restartHostWritersBestEffort(
  deps: MoveDeps,
  voicePaths: VoicePaths
): Promise<void> {
  if (hasParkedMarker(deps.machineDir ?? MACHINE_DIR)) {
    return;
  }
  try {
    if (deps.restartHelpers) {
      await deps.restartHelpers();
      return;
    }
    if (TEST) {
      return;
    }
    if (hostPlatform.keepsVoice === "launchd") {
      if (IS_COMPILED_HELPER) {
        await (deps.voiceStart ? deps.voiceStart() : voiceStart(voicePaths));
      }
      if (existsSync(HOMESERVER_YAML)) {
        await inBridgeTurn(() => restartBridges());
      }
    }
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "move.restart-helpers" });
  }
}

/** Waits with bounded backoff for `memory.lock` to clear before snapshotting, failing cleanly on timeout. */
export async function waitForMemoryLockFree(
  lockPath = MEMORY_LOCK,
  maxWaitMs = MEMORY_LOCK_WAIT_MS,
  sleep: (ms: number) => Promise<void> = (ms) => Bun.sleep(ms),
  onWait?: () => void
): Promise<void> {
  if (held(lockPath) === null) {
    return;
  }
  onWait?.();
  const deadline = performance.now() + maxWaitMs;
  let delayMs = MEMORY_LOCK_BACKOFF_INITIAL_MS;
  while (held(lockPath) !== null) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      throw new MoveError(
        "backup_failed",
        "Another Life process is still updating memory (memory.lock is held). Wait a moment and try again."
      );
    }
    await sleep(Math.min(delayMs, remaining));
    delayMs = Math.min(delayMs * 2, MEMORY_LOCK_BACKOFF_MAX_MS);
  }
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
      await restartHostWritersBestEffort(deps, voicePaths);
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
        "This Mac’s move file is damaged. Use Move Life back here to restore from your backup."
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
