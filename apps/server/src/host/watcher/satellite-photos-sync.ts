import { z } from "zod";

import { clock, daysBefore } from "../../core/clock";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { SOURCES } from "../../memory/units/sources";
import type { SatellitePhotoItem } from "../../sources/photos/photos-satellite";
import {
  MAX_SATELLITE_PHOTO_REMOVALS,
  MAX_SATELLITE_PHOTO_UPSERTS,
  SATELLITE_PHOTO_LIMITS,
} from "../../sources/photos/photos-satellite";
import { describePhotos } from "./describe-photos";
import {
  authedSatelliteFetch,
  checkPairingIdentity,
  fetchSatelliteConfig,
  MAX_SATELLITE_BATCH_BYTES,
  sendSatelliteHeartbeat,
} from "./satellite-client";
import type { SatelliteFetch } from "./satellite-store";
import {
  commitPhotoSyncBatch,
  markPendingPhotoBatch,
  readSatelliteConfig,
  readSatelliteToken,
  readSyncedPhotoHashes,
  SATELLITE_ROOT,
  satellitePaths,
  writeSatelliteConfig,
} from "./satellite-store";

const DESCRIBED_CHECK_BATCH = 500;
const DESCRIBED_CHECK_MAX_BATCHES = 50;
/** Sentinel origin stored in `descriptions.model` for primary-owned photos (matched by `purgePrimarySentinelDescriptions`). */
const PRIMARY_SENTINEL = { origin: "primary" } as const;
const DescribedCheckReply = z.object({
  described: z.array(z.string()),
});

const photoHashOf = (item: SatellitePhotoItem): string =>
  digest("sha256", JSON.stringify(item), 32);

const clamp = (value: string | undefined, max: number): string | undefined =>
  value === undefined ? undefined : value.slice(0, max);

const boundSatellitePhotoItem = (
  item: SatellitePhotoItem
): SatellitePhotoItem => ({
  ...item,
  ...(item.address === undefined
    ? {}
    : { address: item.address.slice(0, SATELLITE_PHOTO_LIMITS.address) }),
  ...(item.caption === undefined
    ? {}
    : { caption: item.caption.slice(0, SATELLITE_PHOTO_LIMITS.caption) }),
  ...(item.cloudGuid === undefined
    ? {}
    : { cloudGuid: item.cloudGuid.slice(0, SATELLITE_PHOTO_LIMITS.cloudGuid) }),
  ...(item.description === undefined
    ? {}
    : {
        description: {
          ...item.description,
          ...(item.description.cloudGuid === undefined
            ? {}
            : {
                cloudGuid: item.description.cloudGuid.slice(
                  0,
                  SATELLITE_PHOTO_LIMITS.cloudGuid
                ),
              }),
          ...(item.description.fingerprint === undefined
            ? {}
            : {
                fingerprint: item.description.fingerprint.slice(
                  0,
                  SATELLITE_PHOTO_LIMITS.fingerprint
                ),
              }),
          model: item.description.model.slice(
            0,
            SATELLITE_PHOTO_LIMITS.descriptionModel
          ),
          ...(item.description.prompt === undefined
            ? {}
            : {
                prompt: item.description.prompt.slice(
                  0,
                  SATELLITE_PHOTO_LIMITS.descriptionPrompt
                ),
              }),
          text: item.description.text.slice(
            0,
            SATELLITE_PHOTO_LIMITS.descriptionText
          ),
        },
      }),
  ...(item.fingerprint === undefined
    ? {}
    : {
        fingerprint: item.fingerprint.slice(
          0,
          SATELLITE_PHOTO_LIMITS.fingerprint
        ),
      }),
  ocr: item.ocr
    .slice(0, SATELLITE_PHOTO_LIMITS.ocrItems)
    .map((s) => s.slice(0, SATELLITE_PHOTO_LIMITS.ocrItem)),
  pictured: item.pictured
    .slice(0, SATELLITE_PHOTO_LIMITS.pictured)
    .map((p) => ({
      ...(p.handle === undefined
        ? {}
        : { handle: clamp(p.handle, SATELLITE_PHOTO_LIMITS.handle) }),
      name: p.name.slice(0, SATELLITE_PHOTO_LIMITS.name),
    })),
  ...(item.place === undefined
    ? {}
    : { place: item.place.slice(0, SATELLITE_PHOTO_LIMITS.place) }),
  scenes: item.scenes
    .slice(0, SATELLITE_PHOTO_LIMITS.sceneItems)
    .map((s) => s.slice(0, SATELLITE_PHOTO_LIMITS.sceneItem)),
  ...(item.zone === undefined
    ? {}
    : { zone: item.zone.slice(0, SATELLITE_PHOTO_LIMITS.zone) }),
});

/**
 * Asks the primary which waiting local photos it already has described (by UUID, cloudGuid, or fingerprint) and marks
 * them handled in the satellite's local descriptions store (with `text: null`) so local Qwen never re-describes photos
 * that were already processed on the primary or moved from this Mac.
 * Returns `true` only when the lookup reached undescribed photos cleanly; returns `false` on transient errors,
 * cancellation, or when the per-pass batch cap is reached so Qwen waits for the next pass instead of re-describing.
 */
async function markPrimaryDescribedPhotos(
  since: Date,
  paths: ReturnType<typeof satellitePaths>,
  expected: { clientId: string; origin: string },
  opts: {
    fetchFn?: SatelliteFetch;
    library?: string;
    now?: () => Date;
    root: string;
  }
): Promise<boolean> {
  const photos = SOURCES.find((src) => src.photos)?.photos;
  if (!photos) {
    return true;
  }
  const checked = new Set<string>();
  for (
    let batchIdx = 0;
    batchIdx < DESCRIBED_CHECK_MAX_BATCHES;
    batchIdx += 1
  ) {
    if (checkPairingIdentity(expected, opts.root, "photos") !== "ok") {
      return false;
    }
    const waiting = photos.waiting(
      DESCRIBED_CHECK_BATCH,
      since,
      opts.library ?? photos.libraryDir,
      paths.photoDescriptions
    );
    const toCheck = waiting.filter((w) => !checked.has(w.uuid));
    if (toCheck.length === 0) {
      return true;
    }
    for (const w of toCheck) {
      checked.add(w.uuid);
    }
    const res = await authedSatelliteFetch(
      "/satellite/photos/described",
      {
        body: JSON.stringify({
          items: toCheck.map((w) => ({
            ...(w.cloudGuid !== undefined ? { cloudGuid: w.cloudGuid } : {}),
            ...(w.fingerprint !== undefined
              ? { fingerprint: w.fingerprint }
              : {}),
            uuid: w.uuid,
          })),
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
      { ...opts, collector: "photos", expected }
    );
    if (res.state !== "ok" || !res.response.ok) {
      return false;
    }
    const parsed = DescribedCheckReply.safeParse(
      await res.response.json().catch(() => null)
    );
    if (!parsed.success) {
      return false;
    }
    if (parsed.data.described.length === 0) {
      return true;
    }
    const known = new Set(parsed.data.described);
    const matched = toCheck.filter((w) => known.has(w.uuid));
    if (matched.length === 0) {
      return true;
    }
    if (checkPairingIdentity(expected, opts.root, "photos") !== "ok") {
      return false;
    }
    photos.writeDescriptions(
      matched.map((w) => ({
        ...(w.cloudGuid !== undefined ? { cloudGuid: w.cloudGuid } : {}),
        ...(w.fingerprint !== undefined ? { fingerprint: w.fingerprint } : {}),
        model: PRIMARY_SENTINEL.origin,
        outcome: "described",
        uuid: w.uuid,
      })),
      paths.photoDescriptions
    );
  }
  return false;
}

/**
 * Runs one bounded photos reconciliation pass on the satellite:
 * 1. Fetches primary config (respecting Photos enablement, `describeEnabled`, `from`, and pre-rendered `prompt`).
 * 2. Runs local `describePhotos()` only when `describeEnabled` is true, with explicit `since`, `prompt`, and
 *    satellite-local `photo-descriptions.sqlite`.
 * 3. Diffs local `Photos.sqlite` against `photo-sync-state.sqlite` to emit byte-bounded `upserts` and `removals`.
 * 4. Commits each chunk to `photo-sync-state.sqlite` ONLY after durable HTTP `200` ack.
 */
export async function syncPhotosPass(
  opts: {
    describe?: typeof describePhotos;
    fetchFn?: SatelliteFetch;
    library?: string;
    now?: () => Date;
    readItems?: (
      since: Date,
      options?: { descriptions?: string; library?: string; prompt?: string }
    ) => SatellitePhotoItem[];
    root?: string;
  } = {}
): Promise<{
  removed: number;
  state:
    | "disabled"
    | "ok"
    | "paused"
    | "reauth_required"
    | "revoked"
    | "transient";
  upserted: number;
}> {
  const root = opts.root ?? SATELLITE_ROOT;
  const cfg = readSatelliteConfig(root);
  if (cfg?.collectors.photos !== true) {
    return { removed: 0, state: "disabled", upserted: 0 };
  }
  if (cfg.paused === true) {
    return { removed: 0, state: "paused", upserted: 0 };
  }
  const initialTok = readSatelliteToken(root);
  if (!initialTok) {
    return { removed: 0, state: "reauth_required", upserted: 0 };
  }
  const expected = { clientId: initialTok.clientId, origin: cfg.origin };
  const remote = await fetchSatelliteConfig({ ...opts, expected });
  if (remote.state !== "ok") {
    return {
      removed: 0,
      state: remote.state === "missing" ? "reauth_required" : remote.state,
      upserted: 0,
    };
  }
  if (!remote.config.photos.enabled) {
    return { removed: 0, state: "disabled", upserted: 0 };
  }
  // Re-check original pairing identity and pause BEFORE starting local description or library scan.
  const preDescribeCheck = checkPairingIdentity(expected, root, "photos");
  if (preDescribeCheck !== "ok") {
    return {
      removed: 0,
      state:
        preDescribeCheck === "disabled" || preDescribeCheck === "paused"
          ? preDescribeCheck
          : "reauth_required",
      upserted: 0,
    };
  }
  const today =
    (opts.now ?? clock)().toISOString().split("T")[0] ?? "2026-01-01";
  const from =
    cfg.photosFrom ?? remote.config.photos.from ?? daysBefore(today, 30);
  const since = new Date(`${from}T00:00:00.000Z`);
  const paths = satellitePaths(root);

  if (
    remote.config.photos.describeEnabled === true &&
    remote.config.photos.prompt !== undefined &&
    remote.config.photos.prompt !== ""
  ) {
    let lookupReady = true;
    if (opts.describe === undefined) {
      try {
        lookupReady = await markPrimaryDescribedPhotos(since, paths, expected, {
          ...(opts.fetchFn !== undefined ? { fetchFn: opts.fetchFn } : {}),
          ...(opts.library !== undefined ? { library: opts.library } : {}),
          ...(opts.now !== undefined ? { now: opts.now } : {}),
          root,
        });
      } catch (error) {
        lookupReady = false;
        log("photos.describe", {
          error: errorOf(error).error,
          ok: false,
          satellite: true,
        });
      }
      // Recheck pairing identity, disable, and pause after the lookup before launching local Qwen.
      const preQwenCheck = checkPairingIdentity(expected, root, "photos");
      if (preQwenCheck !== "ok") {
        return {
          removed: 0,
          state:
            preQwenCheck === "disabled" || preQwenCheck === "paused"
              ? preQwenCheck
              : "reauth_required",
          upserted: 0,
        };
      }
    }
    if (lookupReady) {
      try {
        await (opts.describe ?? describePhotos)(from, {
          descriptions: paths.photoDescriptions,
          ...(opts.library === undefined ? {} : { library: opts.library }),
          prompt: remote.config.photos.prompt,
          since,
        });
      } catch (error) {
        // Description failure (e.g. llama-server unavailable) must not stall photo metadata sync.
        log("photos.describe", {
          error: errorOf(error).error,
          ok: false,
          satellite: true,
        });
      }
    }
  }

  // Re-check original pairing identity and local Photos authorization after potentially long description pass.
  const postDescribeCheck = checkPairingIdentity(expected, root, "photos");
  if (postDescribeCheck !== "ok") {
    return {
      removed: 0,
      state:
        postDescribeCheck === "disabled" || postDescribeCheck === "paused"
          ? postDescribeCheck
          : "reauth_required",
      upserted: 0,
    };
  }

  const previous = readSyncedPhotoHashes(root);
  const sinceIso = since.toISOString();
  // If any `__pending__` photo crossed the rolling cutoff overnight, extend the scan back (with a 1s margin for
  // floating-point Apple timestamp rounding) to cover it without treating ordinary aged-out photos as deletions.
  let scanSince = since;
  for (const prev of previous.values()) {
    if (
      prev.contentHash === "__pending__" &&
      prev.at < scanSince.toISOString()
    ) {
      const pendingDate = new Date(prev.at);
      if (!Number.isNaN(pendingDate.getTime())) {
        const padded = new Date(pendingDate.getTime() - 1000);
        if (padded < scanSince) {
          scanSince = padded;
        }
      }
    }
  }
  const readItems =
    opts.readItems ??
    ((
      s: Date,
      o?: { descriptions?: string; library?: string; prompt?: string }
    ) =>
      SOURCES.find((src) => src.photos)?.photos?.readSatelliteItems(s, o) ??
      []);
  const currentItems = readItems(scanSince, {
    descriptions: paths.photoDescriptions,
    ...(opts.library === undefined ? {} : { library: opts.library }),
  }).map(boundSatellitePhotoItem);
  const seen = new Set<string>();
  let eligibleTotal = 0;
  const toUpsert: { contentHash: string; item: SatellitePhotoItem }[] = [];
  for (const item of currentItems) {
    seen.add(item.uuid);
    const contentHash = photoHashOf(item);
    const prev = previous.get(item.uuid);
    if (item.at < sinceIso && prev?.contentHash !== "__pending__") {
      // Only include pre-cutoff items when reconciling a pending retry; ordinary older photos stay untouched.
      continue;
    }
    if (item.at >= sinceIso) {
      eligibleTotal += 1;
    }
    if (!prev || prev.contentHash !== contentHash) {
      toUpsert.push({ contentHash, item });
    }
  }
  const latestCfg = readSatelliteConfig(root);
  if (
    latestCfg &&
    (latestCfg.photosTotal !== eligibleTotal ||
      latestCfg.photosSinceIso !== sinceIso)
  ) {
    writeSatelliteConfig(
      { ...latestCfg, photosSinceIso: sinceIso, photosTotal: eligibleTotal },
      root
    );
  }
  // Restrict removal detection for acknowledged photos to the authoritative scan range (`>= since`) so older synced
  // photos never age out as false removals, while always reconciling outstanding `__pending__` UUIDs.
  const toRemove = [...previous.entries()]
    .filter(
      ([uuid, prev]) =>
        !seen.has(uuid) &&
        (prev.at >= sinceIso || prev.contentHash === "__pending__")
    )
    .map(([uuid]) => uuid);

  interface PhotoChunk {
    removals: string[];
    upserts: { contentHash: string; item: SatellitePhotoItem }[];
  }
  const pendingChunks: PhotoChunk[] = [];
  let idx = 0;
  let remIdx = 0;
  while (idx < toUpsert.length || remIdx < toRemove.length) {
    const upsertChunk: typeof toUpsert = [];
    let bytes = 64;
    while (
      idx < toUpsert.length &&
      upsertChunk.length < MAX_SATELLITE_PHOTO_UPSERTS
    ) {
      const next = toUpsert[idx];
      if (!next) break;
      const size = Buffer.byteLength(JSON.stringify(next.item)) + 1;
      if (upsertChunk.length > 0 && bytes + size > MAX_SATELLITE_BATCH_BYTES) {
        break;
      }
      upsertChunk.push(next);
      bytes += size;
      idx += 1;
    }
    const removalChunk: string[] = [];
    while (
      remIdx < toRemove.length &&
      removalChunk.length < MAX_SATELLITE_PHOTO_REMOVALS
    ) {
      const nextUuid = toRemove[remIdx];
      if (nextUuid === undefined) break;
      const size = Buffer.byteLength(JSON.stringify(nextUuid)) + 1;
      if (
        (upsertChunk.length > 0 || removalChunk.length > 0) &&
        bytes + size > MAX_SATELLITE_BATCH_BYTES
      ) {
        break;
      }
      removalChunk.push(nextUuid);
      bytes += size;
      remIdx += 1;
    }
    if (upsertChunk.length === 0 && removalChunk.length === 0) {
      break;
    }
    pendingChunks.push({ removals: removalChunk, upserts: upsertChunk });
  }

  // Persist pending markers for the ENTIRE calculated change set before the first chunk upload so an interrupted
  // multi-chunk batch (e.g. >200 removals) never drops later chunks across the midnight rolling cutoff.
  markPendingPhotoBatch(
    toUpsert.map((u) => ({ at: u.item.at, uuid: u.item.uuid })),
    toRemove,
    root
  );

  let upserted = 0;
  let removed = 0;
  while (pendingChunks.length > 0) {
    // Re-check original pairing identity and local Photos authorization before every upload chunk.
    const preChunkCheck = checkPairingIdentity(expected, root, "photos");
    if (preChunkCheck !== "ok") {
      return {
        removed,
        state:
          preChunkCheck === "disabled" || preChunkCheck === "paused"
            ? preChunkCheck
            : "reauth_required",
        upserted,
      };
    }
    const chunk = pendingChunks.shift();
    if (!chunk) break;
    const res = await authedSatelliteFetch(
      "/satellite/photos",
      {
        body: JSON.stringify({
          removals: chunk.removals,
          upserts: chunk.upserts.map((u) => u.item),
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
      { ...opts, collector: "photos", expected }
    );
    if (res.state === "disabled") {
      return { removed, state: "disabled", upserted };
    }
    if (res.state !== "ok") {
      return {
        removed,
        state: res.state === "missing" ? "reauth_required" : res.state,
        upserted,
      };
    }
    if (res.response.status === 409) {
      return { removed, state: "disabled", upserted };
    }
    if (res.response.status === 400 || res.response.status === 413) {
      // Split rejected batches so a single invalid photo never stalls valid photos or removals.
      if (chunk.upserts.length > 0 && chunk.removals.length > 0) {
        pendingChunks.unshift(
          { removals: [], upserts: chunk.upserts },
          { removals: chunk.removals, upserts: [] }
        );
        continue;
      }
      if (chunk.upserts.length > 1) {
        const mid = Math.floor(chunk.upserts.length / 2);
        pendingChunks.unshift(
          { removals: [], upserts: chunk.upserts.slice(0, mid) },
          { removals: [], upserts: chunk.upserts.slice(mid) }
        );
        continue;
      }
      if (chunk.removals.length > 1) {
        const mid = Math.floor(chunk.removals.length / 2);
        pendingChunks.unshift(
          { removals: chunk.removals.slice(0, mid), upserts: [] },
          { removals: chunk.removals.slice(mid), upserts: [] }
        );
        continue;
      }
      log("photos.describe", {
        error: `satellite photo item rejected (${res.response.status})`,
        ok: false,
        satellite: true,
        uuid: chunk.upserts[0]?.item.uuid ?? chunk.removals[0],
      });
      continue;
    }
    if (!res.response.ok) {
      return { removed, state: "transient", upserted };
    }
    if (checkPairingIdentity(expected, root, "photos") !== "ok") {
      return { removed, state: "reauth_required", upserted };
    }
    commitPhotoSyncBatch(
      chunk.upserts.map((u) => ({
        at: u.item.at,
        contentHash: u.contentHash,
        uuid: u.item.uuid,
      })),
      chunk.removals,
      root
    );
    upserted += chunk.upserts.length;
    removed += chunk.removals.length;
    if (pendingChunks.length > 0 && upserted > 0) {
      await sendSatelliteHeartbeat("awake", {
        fetchFn: opts.fetchFn,
        now: opts.now,
        root,
      }).catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "satellite.heartbeat" });
      });
    }
  }
  return { removed, state: "ok", upserted };
}
