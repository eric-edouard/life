import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

import type { MacRequest, RelayAnswer } from "@life/web-relay/wire";
import { z } from "zod";

import { clock, HOUR } from "../../core/clock";
import { readJson } from "../../core/files";
import { MACHINE_DIR } from "../../core/platform";
import { exec } from "../../core/proc";
import { RESTIC_COMPLETE_TAG } from "../../core/restic";
import { expand, settings } from "../../core/settings";
import { readBackupTarget } from "../platform/backup-target";
import type { VoicePaths } from "../processes/voice";
import { stopVoiceServer, voicePathsHere } from "../processes/voice";
import { runVoiceRecordings } from "../processes/voice-recordings-export";
import { isSetUp } from "../setup/init";
import {
  backup,
  backupSettingsOf,
  cloudFoldersOf,
  isBackupReady,
  resolveResticBinary,
  runResticBackupAndTag,
} from "./backup";
import {
  cancelRelayTransferBestEffort,
  collectMoveHandoff,
  snapshotMoveHandoff,
} from "./move-handoff";
import type { ActiveHostLease, LeasePlatform, ParkedState } from "./move-lease";
import {
  clearParkedState,
  currentLeasePlatform,
  isLeaseOwnedElsewhere,
  isOtherHostActive,
  readActiveHostLease,
  readOrCreateHostId,
  readParkedState,
  writeActiveHostLease,
  writeParkedState,
} from "./move-lease";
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

export interface DiscoveredMoveSource {
  activeHost: ActiveHostLease | null;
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

export interface MoveDeps {
  askRelay?: (request: MacRequest) => Promise<RelayAnswer>;
  backup?: typeof backup;
  cloudFolders?: typeof cloudFoldersOf;
  exec?: typeof exec;
  install?: Install;
  isBackupReady?: typeof isBackupReady;
  isSetUp?: () => boolean;
  machineDir?: string;
  platform?: LeasePlatform;
  readBackupTarget?: typeof readBackupTarget;
  resticBin?: string;
  restore?: typeof restore;
  startVoiceAfterRestore?: boolean;
  stateDir?: string;
  stopVoice?: () => Promise<void>;
  voiceExport?: (stagingDir: string) => Promise<void>;
  voiceImport?: (stagedDir: string) => Promise<void>;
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
  deps: Pick<MoveDeps, "cloudFolders"> = {}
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
  deps: MoveDeps
): Promise<string | null> {
  const at = deps.voicePaths ?? voicePathsHere();
  if (!existsSync(join(at.support, "archive.sqlite"))) {
    return null;
  }
  const runExec = deps.exec ?? exec;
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
  const ready = await (deps.isBackupReady ?? isBackupReady)();
  if (!ready) {
    throw new MoveError(
      "backup_not_ready",
      "Your Life backup is not reachable right now. Check your cloud drive and backup key."
    );
  }
  return { password: target.password, repository };
}

/**
 * Parks this computer for migration: verifies backup readiness, ensures no other computer is active,
 * runs immediate verified Life (+ Voice when present) snapshots, stops Voice, and writes both `active-host.json`
 * (`state: "parked"`) and local `MACHINE_DIR/move-parked.json`.
 */
export async function prepareMove(
  deps: MoveDeps = {}
): Promise<PrepareMoveResult> {
  const machineDir = deps.machineDir ?? MACHINE_DIR;
  const hostId = readOrCreateHostId(machineDir);
  const platform = deps.platform ?? currentLeasePlatform();
  const { password, repository } = await verifyPreparePreconditions(
    hostId,
    deps
  );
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
  const voiceSnapshotId = await snapshotVoiceIntoRepo(
    resticBin,
    resticEnv,
    deps
  );
  const handoff = collectMoveHandoff({
    ...(deps.stateDir !== undefined ? { stateDir: deps.stateDir } : {}),
  });
  if (handoff !== null) {
    try {
      await snapshotMoveHandoff({
        env: resticEnv,
        payload: handoff,
        resticBin,
        runExec: deps.exec ?? exec,
      });
    } catch (error) {
      throw new MoveError(
        "backup_failed",
        error instanceof Error
          ? error.message
          : "Failed to save encrypted move handoff snapshot."
      );
    }
  }
  await (deps.stopVoice ? deps.stopVoice() : stopVoiceServer());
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
  return {
    hostId,
    lifeSnapshotId: lifeResult.snapshotId,
    parkedAt,
    repository,
    voiceSnapshotId,
  };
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
  const parked = readParkedState(machineDir);
  if (!parked) {
    throw new MoveError(
      "not_parked",
      "This computer is not parked for a move."
    );
  }
  const lease = readActiveHostLease(parked.repository);
  if (isLeaseOwnedElsewhere(lease, hostId, parked.parkedAt)) {
    throw new MoveError(
      "active_elsewhere",
      "Your Life was already moved to another computer. Restore from backup instead of resuming this older copy.",
      lease
    );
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
