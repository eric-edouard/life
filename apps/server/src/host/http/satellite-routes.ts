import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { Hono } from "hono";
import { z } from "zod";

import { clock, DAY, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { withSyncLock } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { settings } from "../../core/settings";
import { deletionsNow } from "../../memory/corrections/corrections";
import { parseScreenWordsRef } from "../../memory/refs/refs";
import { localDate } from "../../memory/time/zone-store";
import { enabledSources, SOURCES } from "../../memory/units/sources";
import { promptText } from "../../models/prompt-parts";
import {
  descriptionsFromBatch,
  SATELLITE_PHOTOS_DB,
  SatellitePhotosBatch,
  upsertSatellitePhotos,
} from "../../sources/photos/satellite-photos";
import { HEADERS } from "../connector/connector-http";
import { readPairedApps, revokePairedApp } from "../connector/oauth-store";
import { ingestRemoteScreenLook } from "../processes/remember-screen";
import { changeSetting } from "../settings/settings-gate";
import type { Admitted } from "./auth";

// Least-privilege satellite ingest routes (`/satellite/*`, admitted strictly to `satellite: true` tokens in `auth.ts`).
// Privacy: accepts only OCR text of non-excluded windows, normalized photo metadata + text descriptions, and helper
// status heartbeats (computer name, collector switches, paused/sleep state, missing permission names) from the owner's
// own paired secondary computer; never raw screenshots or raw images. Heartbeat stops on Disconnect/Unpair.

const MAX_SCREEN_ITEMS = 50;
const MAX_SCREEN_AGE_MS = 30 * DAY;
const MAX_SCREEN_FUTURE_MS = 5 * MIN;
const MAX_HEARTBEAT_BYTES = 4096;
const SATELLITE_SEQ_FILE = join(LIFE_STATE_DIR, "satellite-screen-seq.json");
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

function writeSatelliteHeartbeat(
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

function touchSatelliteSynced(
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
    revokePairedApp(id);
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
  // Only reset satellite-sourced collectors if no other paired satellite remains.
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

const ScreenWordItem = z
  .object({
    app: z.string().min(1).max(200),
    appName: z.string().min(1).max(200),
    at: z.iso.datetime({ offset: true }),
    lines: z.array(z.string().max(4000)).max(500),
    title: z.string().max(1000),
  })
  .strict();

const SatelliteScreenBatch = z
  .object({
    items: z.array(ScreenWordItem).max(MAX_SCREEN_ITEMS),
    seq: z.number().int().positive(),
  })
  .strict();

function readLastSeq(clientId: string, seqFile: string): number {
  if (!existsSync(seqFile)) {
    return 0;
  }
  const map = readJson<Record<string, number>>(seqFile);
  const v = map?.[clientId];
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 0;
}

function commitSeq(clientId: string, seq: number, seqFile: string): void {
  mkdirSync(dirname(seqFile), { recursive: true });
  withSyncLock(`${seqFile}.lock`, () => {
    const map = readJson<Record<string, number>>(seqFile) ?? {};
    if ((map[clientId] ?? 0) < seq) {
      map[clientId] = seq;
      writeJson(seqFile, map);
    }
  });
}

function isDeletedScreenLook(atMs: number, app: string): boolean {
  const d = deletionsNow();
  const appLower = app.toLowerCase();
  for (const ref of d.refs) {
    const parsed = parseScreenWordsRef(ref);
    if (!(parsed && "span" in parsed)) {
      continue;
    }
    const { span } = parsed;
    if (
      atMs >= Date.parse(span.from) &&
      atMs < Date.parse(span.to) &&
      (span.app === undefined || span.app.toLowerCase() === appLower)
    ) {
      return true;
    }
  }
  return false;
}

export interface SatelliteRouteDeps {
  archiveDir?: string;
  dayOf?: (iso: string) => string;
  descriptionsPath?: string;
  now?: () => Date;
  photosDbPath?: string;
  seqFile?: string;
  statusFile?: string;
}

export function satelliteRoutes(deps: SatelliteRouteDeps = {}) {
  const app = new Hono<Admitted>();
  const nowOf = deps.now ?? clock;
  const seqFile = deps.seqFile ?? SATELLITE_SEQ_FILE;
  const statusFile = deps.statusFile ?? SATELLITE_STATUS_FILE;
  const photosDbPath = deps.photosDbPath ?? SATELLITE_PHOTOS_DB;
  const dayOf = deps.dayOf ?? localDate;

  app.get("/satellite/config", (c) => {
    const s = settings();
    const screenEnabled =
      s.screen?.remembersWords === true && s.screen.source === "satellite";
    const photosCapability = SOURCES.find((src) => src.photos)?.photos;
    const photosEnabled =
      s.photos?.source === "satellite" &&
      photosCapability !== undefined &&
      enabledSources().some((src) => src.name === "photos");
    const from = s.describePhotos?.from;
    const describeEnabled = photosEnabled && from !== undefined && from !== "";
    const photoDescriptionPrompt = describeEnabled
      ? promptText(photosCapability.descriptionPrompt).trim()
      : undefined;
    return c.json(
      {
        photos: {
          describeEnabled,
          enabled: photosEnabled,
          ...(from !== undefined && from !== "" ? { from } : {}),
          ...(photoDescriptionPrompt !== undefined
            ? { prompt: photoDescriptionPrompt }
            : {}),
        },
        screen: {
          enabled: screenEnabled,
          excludedApps: s.screen?.excludedApps ?? [],
        },
      },
      200,
      HEADERS
    );
  });

  app.post("/satellite/screen-words", async (c) => {
    const s = settings();
    if (s.screen?.remembersWords !== true || s.screen.source !== "satellite") {
      return c.json({ error: "screen_disabled" }, 409, HEADERS);
    }
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = SatelliteScreenBatch.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid_payload" }, 400, HEADERS);
    }
    const nowMs = nowOf().getTime();
    for (const item of parsed.data.items) {
      const atMs = Date.parse(item.at);
      if (
        !Number.isFinite(atMs) ||
        atMs > nowMs + MAX_SCREEN_FUTURE_MS ||
        atMs < nowMs - MAX_SCREEN_AGE_MS
      ) {
        return c.json({ error: "invalid_timestamp" }, 400, HEADERS);
      }
    }
    const clientId = c.get("auth").clientId;
    const lastSeq = readLastSeq(clientId, seqFile);
    if (parsed.data.seq <= lastSeq) {
      return c.json({ duplicate: true, kept: 0, seq: lastSeq }, 200, HEADERS);
    }
    let kept = 0;
    let skippedDeleted = 0;
    for (const item of parsed.data.items) {
      const atMs = Date.parse(item.at);
      if (isDeletedScreenLook(atMs, item.app)) {
        skippedDeleted += 1;
        continue;
      }
      if (
        ingestRemoteScreenLook(
          {
            app: item.app,
            appName: item.appName,
            lines: item.lines,
            title: item.title,
          },
          {
            at: new Date(atMs),
            ...(deps.archiveDir === undefined ? {} : { dir: deps.archiveDir }),
          }
        )
      ) {
        kept += 1;
      }
    }
    commitSeq(clientId, parsed.data.seq, seqFile);
    touchSatelliteSynced(clientId, nowOf(), statusFile);
    return c.json(
      { duplicate: false, kept, seq: parsed.data.seq, skippedDeleted },
      200,
      HEADERS
    );
  });

  app.post("/satellite/heartbeat", async (c) => {
    const raw = await c.req.text();
    if (Buffer.byteLength(raw, "utf8") > MAX_HEARTBEAT_BYTES) {
      return c.json({ error: "payload_too_large" }, 413, HEADERS);
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.json({ error: "invalid_payload" }, 400, HEADERS);
    }
    const parsed = SatelliteHeartbeat.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid_payload" }, 400, HEADERS);
    }
    const clientId = c.get("auth").clientId;
    writeSatelliteHeartbeat(clientId, parsed.data, nowOf(), statusFile);
    return c.json({ ok: true }, 200, HEADERS);
  });

  app.post("/satellite/unpair", async (c) => {
    const clientId = c.get("auth").clientId;
    const { revoked } = await disconnectSatelliteOnPrimary({
      clientId,
      statusFile,
    });
    return c.json({ ok: true, revoked: revoked.length }, 200, HEADERS);
  });

  app.post("/satellite/photos", async (c) => {
    const s = settings();
    const photosEnabled =
      s.photos?.source === "satellite" &&
      enabledSources().some((src) => src.name === "photos");
    if (!photosEnabled) {
      return c.json({ error: "photos_disabled" }, 409, HEADERS);
    }
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = SatellitePhotosBatch.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid_payload" }, 400, HEADERS);
    }
    const descriptions = descriptionsFromBatch(parsed.data);
    if (descriptions.length > 0) {
      SOURCES.find((src) => src.photos)?.photos?.writeDescriptions(
        descriptions,
        deps.descriptionsPath
      );
    }
    const result = upsertSatellitePhotos(parsed.data, {
      dayOf,
      now: nowOf(),
      path: photosDbPath,
    });
    touchSatelliteSynced(c.get("auth").clientId, nowOf(), statusFile);
    return c.json(
      {
        descriptions: descriptions.length,
        dirtyDays: result.dirtyDays.length,
        removed: result.removed,
        upserted: result.upserted,
      },
      200,
      HEADERS
    );
  });

  return app;
}
