import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { readJson, writeJson } from "../../core/files";
import { withSyncLock } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { settings } from "../../core/settings";
import { changeSetting } from "../settings/settings-gate";
import { readPairedApps, revokePairedApp } from "./oauth-store";

// File-backed satellite helper status (`LIFE_STATE_DIR/satellite-status.json`) and shared safe disconnect helper.
// Lives in `host/connector/` alongside `oauth-store.ts` so both `host/http/` and `host/status/` can share it cleanly.

export const SATELLITE_STATUS_FILE = join(
  LIFE_STATE_DIR,
  "satellite-status.json"
);

export const SatelliteHeartbeat = z
  .object({
    collectors: z
      .object({
        photos: z.boolean(),
        screenWords: z.boolean(),
      })
      .strict(),
    missingPermissions: z
      .array(z.enum(["screen_recording", "full_disk_access"]))
      .max(4),
    name: z.string().trim().min(1).max(80),
    paused: z.boolean(),
    state: z.enum(["awake", "sleeping"]),
  })
  .strict();
export type SatelliteHeartbeat = z.infer<typeof SatelliteHeartbeat>;

export interface StoredSatelliteStatus extends SatelliteHeartbeat {
  clientId: string;
  lastSeenAt: string;
  lastSyncedAt: string | null;
}

export function readSatelliteStatus(
  statusFile = SATELLITE_STATUS_FILE
): Record<string, StoredSatelliteStatus> {
  if (!existsSync(statusFile)) {
    return {};
  }
  return readJson<Record<string, StoredSatelliteStatus>>(statusFile) ?? {};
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

/**
 * Shared safe disconnect on the primary host, used by both `POST /overview/satellite/disconnect` and
 * `POST /satellite/unpair`. Revokes the target satellite OAuth client(s), clears stored status, and
 * disables capture BEFORE resetting `.source` to `"local"` for any collector currently set to `"satellite"`,
 * leaving already-local collectors and synced history untouched.
 */
export async function disconnectSatelliteOnPrimary({
  clientId,
  statusFile = SATELLITE_STATUS_FILE,
}: {
  clientId?: string;
  statusFile?: string;
} = {}): Promise<{ revoked: string[] }> {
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
  if (existsSync(statusFile)) {
    withSyncLock(`${statusFile}.lock`, () => {
      if (clientId === undefined) {
        rmSync(statusFile, { force: true });
      } else {
        const map = readSatelliteStatus(statusFile);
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
    });
  }
  const remainingSatellites = readPairedApps().filter((a) => a.isSatellite);
  if (remainingSatellites.length === 0) {
    const s = settings();
    const changes: { key: string; value: unknown }[] = [];
    if (s.screen?.source === "satellite") {
      changes.push(
        { key: "screen.remembersWords", value: false },
        { key: "screen.source", value: "local" }
      );
    }
    if (s.photos?.source === "satellite") {
      if (s.sources.includes("photos")) {
        changes.push({
          key: "sources",
          value: s.sources.filter((src) => src !== "photos"),
        });
      }
      changes.push({ key: "photos.source", value: "local" });
    }
    if (changes.length > 0) {
      await changeSetting(changes, "satellite disconnected", "tap", {
        by: "tap",
      });
    }
  }
  return { revoked };
}
