import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

import { clock } from "./clock";
import { readJson, whileBusy, writeJson } from "./files";
import {
  ActiveHostLease,
  hasParkedMarkerIn,
  hostIdPathIn,
  isOtherHostActive,
  leasePathOf,
  ParkedState,
  parkedStatePathIn,
  readActiveHostLease,
  readExistingHostIdIn,
} from "./host-lease-read";
import { log } from "./log";
import { MACHINE_DIR } from "./platform";
import { isLocalRepository } from "./restic";
import { expand, settings } from "./settings";

// Non-PII ownership lease (`active-host.json`, beside the local `restic/` folder) and local parked marker
// (`MACHINE_DIR/move-parked.json`), kept in `core-io` so every layer (sends, agent turns, watcher, backups,
// supervisors) can enforce single-writer takeover without violating one-way layer boundaries.
// Never stores hostnames, user names, or secrets.

export {
  ActiveHostLease,
  isOtherHostActive,
  LeasePlatform,
  leasePathOf,
  ParkedState,
  readActiveHostLease,
} from "./host-lease-read";

/** Path of the local parked marker (`MACHINE_DIR/move-parked.json`). */
export const parkedStatePath = (machineDir = MACHINE_DIR): string =>
  parkedStatePathIn(machineDir);

export const hostIdPath = (machineDir = MACHINE_DIR): string =>
  hostIdPathIn(machineDir);

/** Discovery must never create or repair the machine identity. */
export const readExistingHostId = (
  machineDir = MACHINE_DIR
): string | undefined => readExistingHostIdIn(machineDir);

/** Stable per-machine random UUID (non-PII), created atomically once and reused across moves. */
export function readOrCreateHostId(machineDir = MACHINE_DIR): string {
  const path = hostIdPath(machineDir);
  if (existsSync(path)) {
    const existing = readExistingHostIdIn(machineDir);
    if (existing !== undefined) {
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
  hasParkedMarkerIn(machineDir);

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

export type HostTakeoverCheck =
  | { stopped: false }
  | { reason: "parked"; stopped: true }
  | { lease: ActiveHostLease; reason: "taken_over"; stopped: true };

/**
 * Checks whether this computer must stop acting (already parked locally, or another computer marked itself active in
 * `active-host.json` beside the local backup repository). On detecting takeover, parks this computer locally so all
 * supervisors, watchers, agents, sends, and writers stop.
 */
export function checkHostTakeover(
  opts: {
    machineDir?: string;
    repository?: string;
  } = {}
): HostTakeoverCheck {
  const machineDir = opts.machineDir ?? MACHINE_DIR;
  if (hasParkedMarker(machineDir)) {
    return { reason: "parked", stopped: true };
  }
  const rawRepo = opts.repository ?? settings().backup?.repository;
  if (rawRepo === undefined || rawRepo.trim() === "") {
    return { stopped: false };
  }
  const expanded = expand(rawRepo);
  if (!isLocalRepository(expanded)) {
    return { stopped: false };
  }
  const lease = readActiveHostLease(expanded);
  const hostId = readOrCreateHostId(machineDir);
  if (!isOtherHostActive(lease, hostId) || lease === undefined) {
    return { stopped: false };
  }
  writeParkedState(
    {
      hostId,
      parkedAt: clock().toISOString(),
      repository: resolve(expanded),
      version: 1,
    },
    machineDir
  );
  log("run.error", {
    error: "Another computer took over Life.",
    platform: lease.platform,
    step: "host.taken_over",
  });
  return { lease, reason: "taken_over", stopped: true };
}
