import { existsSync, mkdirSync } from "node:fs";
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
  readDescriptionDetails,
  SATELLITE_PHOTO_LIMITS,
  SATELLITE_PHOTOS_DB,
  SatellitePhotosBatch,
  upsertSatellitePhotos,
} from "../../sources/photos/photos-satellite";
import {
  RemoteSatelliteConfig,
  SatelliteHeartbeat,
  SatelliteHeartbeatReply,
} from "../../wire/host-computer";
import { HEADERS } from "../connector/connector-http";
import { detectFriendlyComputerName } from "../connector/satellite-pair-key";
import {
  readSatelliteDesiredPaused,
  readSatelliteStatus,
  SATELLITE_STATUS_FILE,
  touchSatelliteSynced,
  writeSatelliteHeartbeat,
} from "../connector/satellite-status";
import { isUpdateChecksAllowed } from "../health/update-checks-policy";
import { hostPlatform } from "../platform/host-platform";
import { ingestRemoteScreenLook } from "../processes/remember-screen";
import { makeDisplayProbeCache } from "../settings/display-probes";
import {
  applySatelliteCollect,
  disconnectSatelliteOnPrimary,
} from "../settings/satellite-disconnect";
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

// Unknown fields are stripped, never refused: a helper on a newer version keeps syncing. Known fields stay validated.
const ScreenWordItem = z.object({
  app: z.string().min(1).max(200),
  appName: z.string().min(1).max(200),
  at: z.iso.datetime({ offset: true }),
  lines: z.array(z.string().max(4000)).max(500),
  title: z.string().max(1000),
});

const SatelliteScreenBatch = z.object({
  items: z.array(ScreenWordItem).max(MAX_SCREEN_ITEMS),
  seq: z.number().int().positive(),
});

const SatelliteCollectBody = z.object({
  paused: z.boolean().optional(),
  photos: z.boolean().optional(),
  screenWords: z.boolean().optional(),
});

const MAX_DESCRIBED_CHECK = 500;
const SatelliteDescribedCheckBody = z.object({
  items: z
    .array(
      z.object({
        cloudGuid: z
          .string()
          .min(1)
          .max(SATELLITE_PHOTO_LIMITS.cloudGuid)
          .optional(),
        fingerprint: z
          .string()
          .min(1)
          .max(SATELLITE_PHOTO_LIMITS.fingerprint)
          .optional(),
        uuid: z.string().min(1).max(SATELLITE_PHOTO_LIMITS.uuid),
      })
    )
    .max(MAX_DESCRIBED_CHECK),
});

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
  updatesAllowed?: () => boolean;
}

export function satelliteRoutes(deps: SatelliteRouteDeps = {}) {
  const app = new Hono<Admitted>();
  const nowOf = deps.now ?? clock;
  const seqFile = deps.seqFile ?? SATELLITE_SEQ_FILE;
  const statusFile = deps.statusFile ?? SATELLITE_STATUS_FILE;
  const photosDbPath = deps.photosDbPath ?? SATELLITE_PHOTOS_DB;
  const dayOf = deps.dayOf ?? localDate;

  const primaryComputerCache = makeDisplayProbeCache<
    Awaited<ReturnType<typeof hostPlatform.readHostComputer>> | undefined
  >();

  app.get("/satellite/config", async (c) => {
    const s = settings();
    const screenEnabled =
      s.screen?.remembersWords === true && s.screen.source === "satellite";
    const photosCapability = SOURCES.find((src) => src.photos)?.photos;
    const photosEnabled =
      s.photos?.source === "satellite" &&
      photosCapability !== undefined &&
      enabledSources().some((src) => src.photos !== undefined);
    const from = s.describePhotos?.from;
    const describeEnabled = photosEnabled && from !== undefined && from !== "";
    const photoDescriptionPrompt = describeEnabled
      ? promptText(photosCapability.descriptionPrompt).trim()
      : undefined;
    const hostComputer = await primaryComputerCache("satellite:primary", () =>
      hostPlatform.readHostComputer()
    );
    const name = await detectFriendlyComputerName();
    const clientId = c.get("auth").clientId;
    const paused =
      readSatelliteDesiredPaused(clientId, statusFile) ??
      readSatelliteStatus(statusFile)[clientId]?.paused === true;
    return c.json(
      {
        ...(hostComputer !== undefined && { hostComputer }),
        name,
        paused,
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
      } satisfies RemoteSatelliteConfig,
      200,
      HEADERS
    );
  });

  app.post("/satellite/collect", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = SatelliteCollectBody.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid_payload" }, 400, HEADERS);
    }
    const clientId = c.get("auth").clientId;
    await applySatelliteCollect({
      clientId,
      ...(parsed.data.paused !== undefined && { paused: parsed.data.paused }),
      ...(parsed.data.photos !== undefined && { photos: parsed.data.photos }),
      ...(parsed.data.screenWords !== undefined && {
        screenWords: parsed.data.screenWords,
      }),
      statusFile,
    });
    return c.json({ ok: true }, 200, HEADERS);
  });

  app.post("/satellite/screen-words", async (c) => {
    const s = settings();
    if (s.screen?.remembersWords !== true || s.screen.source !== "satellite") {
      return c.json({ error: "screen_disabled" }, 409, HEADERS);
    }
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = SatelliteScreenBatch.safeParse(body);
    if (!parsed.success) {
      // The version lets the helper tell a bad capture from a version difference: it deletes only the first.
      return c.json(
        { error: "invalid_payload", version: process.env.LIFE_VERSION },
        400,
        HEADERS
      );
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
    // The helper updates itself to this version, from the feed set on that Mac, and only while this host's own update checks are on.
    const reply: Omit<SatelliteHeartbeatReply, "version"> & {
      ok: true;
      version: string | undefined;
    } = {
      ok: true,
      updates: (deps.updatesAllowed ?? isUpdateChecksAllowed)(),
      version: process.env.LIFE_VERSION,
    };
    return c.json(reply, 200, HEADERS);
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
      enabledSources().some((src) => src.photos !== undefined);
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

  // Returns only the subset of requested photo UUIDs that the primary already has described (by UUID, cloudGuid, or
  // fingerprint), never description text — so a second Mac skips re-running local Qwen on already-described photos.
  app.post("/satellite/photos/described", async (c) => {
    const s = settings();
    const photosEnabled =
      s.photos?.source === "satellite" &&
      enabledSources().some((src) => src.photos !== undefined);
    if (!photosEnabled) {
      return c.json({ error: "photos_disabled" }, 409, HEADERS);
    }
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = SatelliteDescribedCheckBody.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "invalid_payload" }, 400, HEADERS);
    }
    if (parsed.data.items.length === 0) {
      return c.json({ described: [] }, 200, HEADERS);
    }
    const uuids = parsed.data.items.map((item) => item.uuid);
    const identities = new Map(
      parsed.data.items.map((item) => [
        item.uuid,
        {
          ...(item.cloudGuid !== undefined
            ? { cloudGuid: item.cloudGuid }
            : {}),
          ...(item.fingerprint !== undefined
            ? { fingerprint: item.fingerprint }
            : {}),
        },
      ])
    );
    const found = readDescriptionDetails(
      uuids,
      deps.descriptionsPath,
      identities
    );
    return c.json({ described: [...found.keys()] }, 200, HEADERS);
  });

  return app;
}
