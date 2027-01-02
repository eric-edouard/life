import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import type { MacRequest, RelayAnswer } from "@life/web-relay/wire";
import { z } from "zod";

import { HOUR, MIN, SECOND } from "../../core/clock";
import { readJson, whileBusy } from "../../core/files";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { held } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { TEST } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import type { exec } from "../../core/proc";
import { RESTIC_COMPLETE_TAG } from "../../core/restic";
import { expand, settings } from "../../core/settings";
import { LOCK as MEMORY_LOCK } from "../../memory/store/memory-lock";
import {
  HOMESERVER_YAML,
  inBridgeTurn,
  restartBridges,
  stopBridges,
} from "../bridges/bridges";
import type { readBackupTarget } from "../platform/backup-target";
import { hostPlatform } from "../platform/host-platform";
import type { VoicePaths } from "../processes/voice";
import {
  isVoiceAnswering,
  VOICE_CHILDREN,
  voiceStart,
} from "../processes/voice";
import { isSetUp } from "../setup/init";
import type { backup } from "./backup";
import { backupSettingsOf, cloudFoldersOf } from "./backup";
import type { LeasePlatform, ParkedState } from "./move-lease";
import {
  ActiveHostLease,
  currentLeasePlatform,
  hasParkedMarker,
  isOtherHostActive,
  leasePathOf,
  readActiveHostLease,
  readExistingHostId,
  readOrCreateHostId,
  readParkedState,
} from "./move-lease";
import type { Install, restore } from "./restore";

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

/** macOS launchd jobs stopped during move prepare/restore (`com.ericedouard.life.<job>`). */
export const MAC_MOVE_STOP_JOBS = [
  "bridges",
  ...VOICE_CHILDREN.map((c) => `voice-${c}`),
  "ota",
] as const;

export const MEMORY_LOCK_WAIT_MS = 60 * SECOND;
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
