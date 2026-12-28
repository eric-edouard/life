import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

import { clock, HOUR } from "../../core/clock";
import { readJson, whileBusy, writeJson } from "../../core/files";
import { MACHINE_DIR } from "../../core/platform";
import { hostPlatform } from "../platform/host-platform";

// Non-PII ownership lease (`active-host.json`, beside the `restic/` repo folder) and local parked marker
// (`MACHINE_DIR/move-parked.json`) for moving a Life instance between computers without split-brain.
// Never stores hostnames, user names, or secrets.

export const LeasePlatform = z.enum(["darwin", "win32", "linux"]);
export type LeasePlatform = z.infer<typeof LeasePlatform>;

export const ActiveHostLease = z
  .object({
    hostId: z.string().min(8).max(128),
    lifeSnapshotId: z.string().min(1).optional(),
    parkedAt: z.string().datetime().optional(),
    platform: LeasePlatform,
    state: z.enum(["active", "parked"]),
    updatedAt: z.string().datetime(),
    version: z.literal(1),
    voiceSnapshotId: z.string().min(1).optional(),
  })
  .strict();
export type ActiveHostLease = z.infer<typeof ActiveHostLease>;

export const ParkedState = z
  .object({
    hostId: z.string().min(8).max(128),
    lifeSnapshotId: z.string().min(1).optional(),
    parkedAt: z.string().datetime(),
    repository: z.string().min(1),
    version: z.literal(1),
    voiceSnapshotId: z.string().min(1).optional(),
  })
  .strict();
export type ParkedState = z.infer<typeof ParkedState>;

export const MoveGateState = z
  .object({
    pid: z.number().int().positive(),
    startedAt: z.string().datetime(),
  })
  .strict();
export type MoveGateState = z.infer<typeof MoveGateState>;
export type MoveGateKind = "preparing" | "restoring";

/** Max age for transient `move-preparing.json` / `move-restoring.json` gates so a crash/SIGKILL never strands helpers. */
export const MOVE_GATE_MAX_AGE_MS = 2 * HOUR;
const MAX_PID = 2_147_483_647;

/** Whether `pid` refers to a currently alive process (`EPERM` means alive under another user; `ESRCH` means dead). */
export function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > MAX_PID) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "EPERM"
    );
  }
}

export const moveGatePath = (
  kind: MoveGateKind,
  machineDir = MACHINE_DIR
): string => join(machineDir, `move-${kind}.json`);

/** Atomically writes a PID-stamped transient move gate (`move-preparing.json` or `move-restoring.json`). */
export function writeMoveGate(
  kind: MoveGateKind,
  machineDir = MACHINE_DIR,
  state: MoveGateState = { pid: process.pid, startedAt: clock().toISOString() }
): MoveGateState {
  const parsed = MoveGateState.parse(state);
  const path = moveGatePath(kind, machineDir);
  whileBusy(() => writeJson(path, parsed));
  return parsed;
}

/** Removes a transient move gate file if present. */
export function clearMoveGate(
  kind: MoveGateKind,
  machineDir = MACHINE_DIR
): void {
  const path = moveGatePath(kind, machineDir);
  if (!existsSync(path)) {
    return;
  }
  whileBusy(() => rmSync(path, { force: true }));
}

/**
 * Whether `move-<kind>.json` is active right now: valid JSON, holder PID is alive, and started within `MOVE_GATE_MAX_AGE_MS`.
 * Stale files left by a `SIGKILL`/crash are ignored automatically.
 */
export function isMoveGateActive(
  kind: MoveGateKind,
  machineDir = MACHINE_DIR,
  opts: { nowMs?: number; pidAlive?: (pid: number) => boolean } = {}
): boolean {
  const raw = readJson<unknown>(moveGatePath(kind, machineDir));
  if (raw === undefined) {
    return false;
  }
  const parsed = MoveGateState.safeParse(raw);
  if (!parsed.success) {
    return false;
  }
  const startedMs = Date.parse(parsed.data.startedAt);
  const nowMs = opts.nowMs ?? clock().getTime();
  if (
    !Number.isFinite(startedMs) ||
    nowMs - startedMs >= MOVE_GATE_MAX_AGE_MS
  ) {
    return false;
  }
  return (opts.pidAlive ?? isPidAlive)(parsed.data.pid);
}

export const isMovePreparing = (
  machineDir = MACHINE_DIR,
  opts?: { nowMs?: number; pidAlive?: (pid: number) => boolean }
): boolean => isMoveGateActive("preparing", machineDir, opts);

export const isMoveRestoring = (
  machineDir = MACHINE_DIR,
  opts?: { nowMs?: number; pidAlive?: (pid: number) => boolean }
): boolean => isMoveGateActive("restoring", machineDir, opts);

/** Whether a live `move prepare` or `move restore` is currently holding a transient gate. */
export const isMoveInProgress = (
  machineDir = MACHINE_DIR,
  opts?: { nowMs?: number; pidAlive?: (pid: number) => boolean }
): boolean =>
  isMovePreparing(machineDir, opts) || isMoveRestoring(machineDir, opts);

const HOST_ID_RE = /^[a-zA-Z0-9-]{8,128}$/u;

export const currentLeasePlatform = (): LeasePlatform =>
  hostPlatform.resticPlatform;

/** Path of the non-PII handoff lease file beside a local `restic/` repository folder. */
export const leasePathOf = (repository: string): string =>
  join(dirname(resolve(repository)), "active-host.json");

export const parkedStatePath = (machineDir = MACHINE_DIR): string =>
  join(machineDir, "move-parked.json");

export const hostIdPath = (machineDir = MACHINE_DIR): string =>
  join(machineDir, "host-id");

/** Stable per-machine random UUID (non-PII), created atomically once and reused across moves. */
export function readOrCreateHostId(machineDir = MACHINE_DIR): string {
  const path = hostIdPath(machineDir);
  if (existsSync(path)) {
    const existing = readFileSync(path, "utf8").trim();
    if (HOST_ID_RE.test(existing)) {
      return existing;
    }
    rmSync(path, { force: true });
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, `${randomUUID()}\n`, "utf8");
  try {
    linkSync(tmp, path);
  } catch {
    // Another process created host-id concurrently; read its value.
  } finally {
    rmSync(tmp, { force: true });
  }
  return readFileSync(path, "utf8").trim();
}

/** Reads and validates `active-host.json` beside `repository`; returns undefined if absent or invalid. */
export function readActiveHostLease(
  repository: string
): ActiveHostLease | undefined {
  const raw = readJson<unknown>(leasePathOf(repository));
  if (raw === undefined) {
    return undefined;
  }
  const parsed = ActiveHostLease.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** Validates and atomically writes `active-host.json` beside `repository` (tolerating Windows sync locks). */
export function writeActiveHostLease(
  repository: string,
  lease: ActiveHostLease
): ActiveHostLease {
  const parsed = ActiveHostLease.parse(lease);
  const path = leasePathOf(repository);
  whileBusy(() => writeJson(path, parsed));
  return parsed;
}

/** Reads the local parked marker (`MACHINE_DIR/move-parked.json`), or undefined when not parked. */
export function readParkedState(
  machineDir = MACHINE_DIR
): ParkedState | undefined {
  const raw = readJson<unknown>(parkedStatePath(machineDir));
  if (raw === undefined) {
    return undefined;
  }
  const parsed = ParkedState.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** Whether the local parked marker file exists on disk (including if damaged). */
export const hasParkedMarker = (machineDir = MACHINE_DIR): boolean =>
  existsSync(parkedStatePath(machineDir));

/** Whether this computer is currently parked for migration. */
export const isMoveParked = (machineDir = MACHINE_DIR): boolean =>
  readParkedState(machineDir) !== undefined;

/** Atomically writes the local parked marker. */
export function writeParkedState(
  state: ParkedState,
  machineDir = MACHINE_DIR
): ParkedState {
  const parsed = ParkedState.parse(state);
  const path = parkedStatePath(machineDir);
  whileBusy(() => writeJson(path, parsed));
  return parsed;
}

/** Removes the local parked marker (tolerating Windows brief locks). */
export function clearParkedState(machineDir = MACHINE_DIR): void {
  const path = parkedStatePath(machineDir);
  if (!existsSync(path)) {
    return;
  }
  whileBusy(() => rmSync(path, { force: true }));
}

/** Whether `lease` shows a different computer currently owning Life in `active` state. */
export const isOtherHostActive = (
  lease: ActiveHostLease | undefined,
  thisHostId: string
): boolean =>
  lease !== undefined &&
  lease.state === "active" &&
  lease.hostId !== thisHostId;

/**
 * Whether `lease` shows a different computer claimed ownership (active now, or parked at/after this machine's park time).
 * Uses numeric `Date.parse` comparison.
 */
export const isLeaseOwnedElsewhere = (
  lease: ActiveHostLease | undefined,
  thisHostId: string,
  localParkedAt?: string
): boolean => {
  if (lease === undefined || lease.hostId === thisHostId) {
    return false;
  }
  if (lease.state === "active") {
    return true;
  }
  if (localParkedAt === undefined) {
    return true;
  }
  return Date.parse(lease.updatedAt) >= Date.parse(localParkedAt);
};
