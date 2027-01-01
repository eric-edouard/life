import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock, HOUR } from "../../core/clock";
import { readJson, whileBusy, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MACHINE_DIR } from "../../core/platform";
import { hostPlatform } from "../platform/host-platform";

// Re-export shared non-PII ownership lease and local parked marker helpers from `core/host-lease`
// alongside transient move-in-progress gates (`move-preparing.json`, `move-restoring.json`).
export type { HostTakeoverCheck } from "../../core/host-lease";
export {
  ActiveHostLease,
  checkHostTakeover,
  clearParkedState,
  hasParkedMarker,
  hostIdPath,
  isLeaseOwnedElsewhere,
  isMoveParked,
  isOtherHostActive,
  LeasePlatform,
  leasePathOf,
  ParkedState,
  parkedStatePath,
  readActiveHostLease,
  readExistingHostId,
  readOrCreateHostId,
  readParkedState,
  writeActiveHostLease,
  writeParkedState,
} from "../../core/host-lease";

export const currentLeasePlatform = () => hostPlatform.resticPlatform;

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

const stagingIn = (machineDir: string) => join(machineDir, "move-staging");

/** One folder Windows still holds open must not keep the others. */
function forgetOne(folder: string): void {
  try {
    rmSync(folder, { force: true, recursive: true });
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "move.staging.left" });
  }
}

/** Deletes what a move that crashed left unpacked: each folder is named after the process that made it. Never throws. */
export function forgetMoveStaging(machineDir = MACHINE_DIR): void {
  const root = stagingIn(machineDir);
  try {
    for (const name of existsSync(root) ? readdirSync(root) : []) {
      const pid = Number(name.split("-")[0]);
      if (!(pid > 0 && isPidAlive(pid))) {
        forgetOne(join(root, name));
      }
    }
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "move.staging.left" });
  }
}

/**
 * A private folder for a move's unpacked memory, recordings or sign-ins, inside Life's own folder and never in the
 * system's temporary one: there a crash would leave them readable outside Life's encrypted storage.
 */
export function makeMoveStaging(
  name: string,
  machineDir = MACHINE_DIR
): string {
  forgetMoveStaging(machineDir);
  mkdirSync(stagingIn(machineDir), { mode: 0o700, recursive: true });
  return mkdtempSync(join(stagingIn(machineDir), `${process.pid}-${name}-`));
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
  opts: {
    ignoreAge?: boolean;
    nowMs?: number;
    pidAlive?: (pid: number) => boolean;
  } = {}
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
    (opts.ignoreAge !== true && nowMs - startedMs >= MOVE_GATE_MAX_AGE_MS)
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
