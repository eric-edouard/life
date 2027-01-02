import { closeSync, existsSync, lstatSync, openSync, readSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { z } from "zod";

import { readJson } from "./files";
import { isLocalRepository } from "./restic";

// Read-only ownership lease (`active-host.json`, beside the local `restic/` folder) and local parked
// marker (`<machineDir>/move-parked.json`) helpers shared by Life and Voice without pulling
// `core/platform`, `core/settings`, or `core/log`. Never stores hostnames, user names, or secrets.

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
    vaultItemsSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .optional(),
    version: z.literal(1),
    voiceSnapshotId: z.string().min(1).optional(),
  })
  .strict();
export type ParkedState = z.infer<typeof ParkedState>;

const HOST_ID_RE = /^[a-zA-Z0-9-]{8,128}$/u;

/** Path of the local parked marker (`<machineDir>/move-parked.json`). */
export const parkedStatePathIn = (machineDir: string): string =>
  join(machineDir, "move-parked.json");

/** Path of the non-PII handoff lease file beside a local `restic/` repository folder. */
export const leasePathOf = (repository: string): string =>
  join(dirname(resolve(repository)), "active-host.json");

export const hostIdPathIn = (machineDir: string): string =>
  join(machineDir, "host-id");

/** Discovery must never create or repair the machine identity; read is bounded to 256 bytes. */
export function readExistingHostIdIn(machineDir: string): string | undefined {
  const path = hostIdPathIn(machineDir);
  try {
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) {
      return undefined;
    }
    const buf = Buffer.alloc(256);
    const fd = openSync(path, "r");
    try {
      const n = readSync(fd, buf, 0, buf.length, 0);
      if (n === 0 || n === buf.length) {
        return undefined;
      }
      const id = buf.subarray(0, n).toString("utf8").trim();
      return HOST_ID_RE.test(id) ? id : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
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

/** Whether the local parked marker file exists on disk (including if damaged). */
export const hasParkedMarkerIn = (machineDir: string): boolean =>
  existsSync(parkedStatePathIn(machineDir));

/** Whether `lease` shows a different computer currently owning Life in `active` state. */
export const isOtherHostActive = (
  lease: ActiveHostLease | undefined,
  thisHostId: string
): boolean =>
  lease !== undefined &&
  lease.state === "active" &&
  lease.hostId !== thisHostId;

/** Read-only check for local park marker or active-host lease owned by another host. */
export function isHostTakenOverReadOnly(
  machineDir: string,
  repository: string | undefined
): boolean {
  if (hasParkedMarkerIn(machineDir)) {
    return true;
  }
  if (
    repository === undefined ||
    repository === "" ||
    !isLocalRepository(repository)
  ) {
    return false;
  }
  const lease = readActiveHostLease(repository);
  if (lease?.state !== "active") {
    return false;
  }
  const hostId = readExistingHostIdIn(machineDir);
  return hostId === undefined || isOtherHostActive(lease, hostId);
}
