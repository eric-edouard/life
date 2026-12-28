import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { readJson, writeJson } from "../../core/files";
import { withSyncLock } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import {
  HostComputer,
  type SatelliteLiveState,
  SatelliteUpdateState,
} from "../../wire/host-computer";
import { readPairedApps, revokePairedApp } from "./oauth-store";

// File-backed satellite helper status (`LIFE_STATE_DIR/satellite-status.json`) and shared safe disconnect helper.
// Lives in `host/connector/` alongside `oauth-store.ts` so both `host/http/` and `host/status/` can share it cleanly.

export const SATELLITE_STATUS_FILE = join(
  LIFE_STATE_DIR,
  "satellite-status.json"
);

const SEMVER = z
  .string()
  .max(32)
  .regex(/^\d+\.\d+\.\d+$/u);

// Intentionally non-strict so newer helpers adding optional fields never look offline on older primaries.
export const SatelliteHeartbeat = z.object({
  appVersion: SEMVER.optional(),
  availableVersion: SEMVER.optional(),
  collectors: z
    .object({
      photos: z.boolean(),
      screenWords: z.boolean(),
    })
    .strict(),
  files: z.boolean().optional(),
  hostComputer: HostComputer.optional(),
  missingPermissions: z
    .array(z.enum(["screen_recording", "full_disk_access"]))
    .max(4),
  name: z.string().trim().min(1).max(80),
  paused: z.boolean(),
  photosSynced: z.number().int().nonnegative().optional(),
  photosTotal: z.number().int().nonnegative().optional(),
  shape: z.enum(["laptop", "mini"]).optional(),
  state: z.enum(["awake", "sleeping"]),
  updateState: SatelliteUpdateState.optional(),
});
export type SatelliteHeartbeat = z.infer<typeof SatelliteHeartbeat>;

export const SATELLITE_OFFLINE_MS = 15 * 60 * 1000;

/** Canonical `HostComputer` extracted from a stored heartbeat (preserving `hasScreen` when present). */
export function satelliteHostComputerOf(
  st: StoredSatelliteStatus | undefined
): HostComputer | undefined {
  if (st?.hostComputer) {
    return st.hostComputer;
  }
  if (st?.shape) {
    return { shape: st.shape };
  }
  return undefined;
}

/** Single deterministic helper state: `never_seen > offline > asleep > paused > updating > awake`. */
export function satelliteLiveStateOf({
  now,
  offlineMs = SATELLITE_OFFLINE_MS,
  st,
}: {
  now: Date;
  offlineMs?: number;
  st: StoredSatelliteStatus | undefined;
}): SatelliteLiveState {
  if (!st) {
    return "never_seen";
  }
  const lastSeenMs = Date.parse(st.lastSeenAt);
  if (!Number.isFinite(lastSeenMs) || now.getTime() - lastSeenMs > offlineMs) {
    return "offline";
  }
  if (st.state === "sleeping") {
    return "asleep";
  }
  if (st.paused) {
    return "paused";
  }
  if (st.updateState === "updating") {
    return "updating";
  }
  return "awake";
}

export interface StoredSatelliteStatus extends SatelliteHeartbeat {
  clientId: string;
  lastSeenAt: string;
  lastSyncedAt: string | null;
}

const pauseFileOf = (statusFile: string) => `${statusFile}.pause.json`;

function readDesiredPausedMap(statusFile: string): Record<string, boolean> {
  const p = pauseFileOf(statusFile);
  if (!existsSync(p)) {
    return {};
  }
  const raw = readJson<Record<string, unknown>>(p);
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "boolean") {
      out[k] = v;
    }
  }
  return out;
}

export function readSatelliteDesiredPaused(
  clientId: string,
  statusFile = SATELLITE_STATUS_FILE
): boolean | undefined {
  return readDesiredPausedMap(statusFile)[clientId];
}

export function readSatelliteStatus(
  statusFile = SATELLITE_STATUS_FILE
): Record<string, StoredSatelliteStatus> {
  if (!existsSync(statusFile)) {
    return {};
  }
  const map = readJson<Record<string, StoredSatelliteStatus>>(statusFile) ?? {};
  const desired = readDesiredPausedMap(statusFile);
  for (const [clientId, entry] of Object.entries(map)) {
    const requested = desired[clientId];
    if (requested !== undefined) {
      map[clientId] = { ...entry, paused: requested };
    }
  }
  return map;
}

export function writeSatelliteHeartbeat(
  clientId: string,
  hb: SatelliteHeartbeat,
  now: Date,
  statusFile = SATELLITE_STATUS_FILE
): void {
  mkdirSync(dirname(statusFile), { recursive: true });
  withSyncLock(`${statusFile}.lock`, () => {
    const map = readSatelliteStatus(statusFile);
    const prev = map[clientId];
    map[clientId] = {
      ...hb,
      clientId,
      lastSeenAt: now.toISOString(),
      lastSyncedAt: prev?.lastSyncedAt ?? null,
    };
    writeJson(statusFile, map);
  });
}

export function touchSatelliteSynced(
  clientId: string,
  now: Date,
  statusFile = SATELLITE_STATUS_FILE
): void {
  mkdirSync(dirname(statusFile), { recursive: true });
  withSyncLock(`${statusFile}.lock`, () => {
    const map = readSatelliteStatus(statusFile);
    const prev = map[clientId];
    if (prev) {
      map[clientId] = {
        ...prev,
        lastSeenAt: now.toISOString(),
        lastSyncedAt: now.toISOString(),
      };
      writeJson(statusFile, map);
    }
  });
}

/** Persists the authoritative requested pause state for a paired helper (works even before first heartbeat, never overwritten by in-flight heartbeats). */
export function setSatellitePaused(
  clientId: string,
  paused: boolean,
  statusFile = SATELLITE_STATUS_FILE
): void {
  mkdirSync(dirname(statusFile), { recursive: true });
  withSyncLock(`${statusFile}.lock`, () => {
    const p = pauseFileOf(statusFile);
    const desired = readDesiredPausedMap(statusFile);
    desired[clientId] = paused;
    writeJson(p, desired);
    if (existsSync(statusFile)) {
      const map =
        readJson<Record<string, StoredSatelliteStatus>>(statusFile) ?? {};
      const prev = map[clientId];
      if (prev) {
        map[clientId] = { ...prev, paused };
        writeJson(statusFile, map);
      }
    }
  });
}

/** Revokes target satellite OAuth client(s) and clears their entries in `satellite-status.json`. */
export function revokeSatelliteClients({
  clientId,
  statusFile = SATELLITE_STATUS_FILE,
}: {
  clientId?: string;
  statusFile?: string;
} = {}): { revoked: string[] } {
  const pairedSatellites = readPairedApps().filter((a) => a.isSatellite);
  const targets =
    clientId !== undefined
      ? pairedSatellites
          .filter((a) => a.client === clientId)
          .map((a) => a.client)
      : pairedSatellites.map((a) => a.client);
  const revoked: string[] = [];
  for (const id of targets) {
    revokePairedApp(id, "satellite disconnected", "tap");
    revoked.push(id);
  }
  if (existsSync(statusFile) || existsSync(pauseFileOf(statusFile))) {
    withSyncLock(`${statusFile}.lock`, () => {
      const p = pauseFileOf(statusFile);
      if (clientId === undefined) {
        rmSync(statusFile, { force: true });
        rmSync(p, { force: true });
      } else {
        if (existsSync(statusFile)) {
          const map =
            readJson<Record<string, StoredSatelliteStatus>>(statusFile) ?? {};
          if (clientId in map) {
            const remaining = Object.fromEntries(
              Object.entries(map).filter(([k]) => k !== clientId)
            );
            if (Object.keys(remaining).length === 0) {
              rmSync(statusFile, { force: true });
            } else {
              writeJson(statusFile, remaining);
            }
          }
        }
        if (existsSync(p)) {
          const desired = readDesiredPausedMap(statusFile);
          if (clientId in desired) {
            const remaining = Object.fromEntries(
              Object.entries(desired).filter(([k]) => k !== clientId)
            );
            if (Object.keys(remaining).length === 0) {
              rmSync(p, { force: true });
            } else {
              writeJson(p, remaining);
            }
          }
        }
      }
    });
  }
  return { revoked };
}
