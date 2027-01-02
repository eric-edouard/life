import { z } from "zod";

import { clock, daysBefore, MIN, SECOND } from "../../core/clock";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { permissionsHelperPath } from "../../core/platform";
import { execOk } from "../../core/proc";
import { SOURCES } from "../../memory/units/sources";
import type { SatellitePhotoItem } from "../../sources/photos/photos-satellite";
import {
  MAX_SATELLITE_PHOTO_REMOVALS,
  MAX_SATELLITE_PHOTO_UPSERTS,
  SATELLITE_PHOTO_LIMITS,
} from "../../sources/photos/photos-satellite";
import {
  RemoteSatelliteConfig,
  SATELLITE_VERSION,
  SatelliteHeartbeatReply,
} from "../../wire/host-computer";
import type { SatelliteHeartbeat } from "../../wire/host-computer";
import { detectFriendlyComputerName } from "../connector/satellite-pair-key";
import { hostPlatform } from "../platform/host-platform";
import { readFullDiskAccess } from "../platform/mac-access";
import {
  isScreenLookExcluded,
  screenWords,
} from "../processes/remember-screen";
import { describePhotos } from "./describe-photos";
import type { LifeApp } from "./satellite-follow";
import { LIFE_APP, lookAfterLifeApp } from "./satellite-follow";
import type {
  PendingCollect,
  SatelliteFetch,
  SpooledScreenItem,
} from "./satellite-store";
import {
  advanceScreenSeq,
  appendScreenSpool,
  clearPendingScreenBatch,
  commitPhotoSyncBatch,
  dropScreenSpoolPrefix,
  ensureValidAccessToken,
  markPendingPhotoBatch,
  purgeScreenSpool,
  readFilesAccess,
  readHelperFollow,
  readHelperUpdateState,
  readHostVersion,
  readNextScreenSeq,
  readPendingScreenBatch,
  readSatelliteConfig,
  readSatelliteToken,
  readScreenSpool,
  readSyncedPhotoHashes,
  SATELLITE_ROOT,
  satellitePaths,
  writeHostVersion,
  writePendingScreenBatch,
  writeSatelliteConfig,
  writeScreenSpool,
} from "./satellite-store";

// MacBook Satellite runner: executes `screen-words` (reusing `remember-screen.ts`'s `screenWords({ keep, recordStatus: false })`
// and pre-spool privacy filtering via `isScreenLookExcluded`) and `photos` (+ local Qwen `describePhotos()` with
// injected `since`, `prompt`, and satellite-local `descriptions` path), flushing byte-bounded batches over HTTPS.

const FLUSH_BATCH_MAX = 50;
/** Stay comfortably under the gateway's 256 KiB body limit. */
const MAX_BATCH_BYTES = 200 * 1024;
const FLUSH_BASE_MS = 5 * SECOND;
const FLUSH_MAX_BACKOFF_MS = 5 * MIN;
const CONFIG_EVERY_MS = 5 * SECOND;
const HEARTBEAT_EVERY_MS = 5 * MIN;
const LIFE_APP_EVERY_MS = MIN;
const PHOTOS_EVERY_MS = 10 * MIN;
const HTTP_TIMEOUT_MS = 15 * SECOND;

type AuthedFetchOutcome =
  | { response: Response; state: "ok" }
  | {
      state:
        | "disabled"
        | "missing"
        | "paused"
        | "reauth_required"
        | "revoked"
        | "transient";
    };

type PairingCheck = "disabled" | "missing" | "ok" | "paused";

function checkPairingIdentity(
  expected: { clientId: string; origin: string },
  root: string,
  collector?: "files" | "photos" | "screenWords"
): PairingCheck {
  const currentCfg = readSatelliteConfig(root);
  const currentTok = readSatelliteToken(root);
  if (
    !currentCfg ||
    !currentTok ||
    currentCfg.origin !== expected.origin ||
    currentTok.clientId !== expected.clientId ||
    (currentTok.origin !== undefined && currentTok.origin !== expected.origin)
  ) {
    return "missing";
  }
  if (collector === "files") {
    return readFilesAccess(root).clientId === expected.clientId
      ? "ok"
      : "disabled";
  }
  if (collector !== undefined) {
    if (currentCfg.collectors[collector] !== true) {
      return "disabled";
    }
    if (currentCfg.paused === true) {
      return "paused";
    }
  }
  return "ok";
}

export async function authedSatelliteFetch(
  path: string,
  init: RequestInit,
  {
    collector,
    expected: explicitExpected,
    fetchFn = fetch,
    now = clock,
    root = SATELLITE_ROOT,
    signal,
    timeoutMs = HTTP_TIMEOUT_MS,
  }: {
    collector?: "files" | "photos" | "screenWords";
    expected?: { clientId: string; origin: string };
    fetchFn?: SatelliteFetch;
    now?: () => Date;
    root?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {}
): Promise<AuthedFetchOutcome> {
  const cfg = readSatelliteConfig(root);
  const initialTok = readSatelliteToken(root);
  if (!cfg || !initialTok) {
    return { state: "missing" };
  }
  const expected = explicitExpected ?? {
    clientId: initialTok.clientId,
    origin: cfg.origin,
  };
  const url = `${expected.origin.replace(/\/$/, "")}${path}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const preCheck = checkPairingIdentity(expected, root, collector);
    if (preCheck !== "ok") {
      return { state: preCheck };
    }
    const tok = await ensureValidAccessToken({
      fetchFn,
      forceRefresh: attempt === 1,
      now,
      root,
    });
    if (tok.state !== "ok") {
      return { state: tok.state };
    }
    // Revalidate pairing identity (same origin + clientId) and collector authorization AFTER refresh and BEFORE send.
    const postRefreshCheck = checkPairingIdentity(expected, root, collector);
    if (postRefreshCheck !== "ok") {
      return { state: postRefreshCheck };
    }
    let res: Response;
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${tok.accessToken}`);
    try {
      res = await fetchFn(url, {
        ...init,
        headers,
        redirect: "error",
        signal: AbortSignal.any([
          AbortSignal.timeout(timeoutMs),
          ...(signal === undefined ? [] : [signal]),
        ]),
      });
    } catch {
      return { state: "transient" };
    }
    // Revalidate pairing identity and collector AFTER the in-flight response returns so unpair/re-pair/disable
    // never retries with a different host's token or resurrects deleted local spool state on 400/413.
    const postResponseCheck = checkPairingIdentity(expected, root, collector);
    if (postResponseCheck !== "ok") {
      return { state: postResponseCheck };
    }
    if (res.status === 401 && attempt === 0) {
      continue;
    }
    if (res.status === 401) {
      return { state: "revoked" };
    }
    if (res.status >= 500 || res.status === 429) {
      return { state: "transient" };
    }
    return { response: res, state: "ok" };
  }
  return { state: "transient" };
}

export async function fetchSatelliteConfig(
  opts: {
    expected?: { clientId: string; origin: string };
    fetchFn?: SatelliteFetch;
    now?: () => Date;
    root?: string;
  } = {}
): Promise<
  | { config: RemoteSatelliteConfig; state: "ok" }
  | { state: "missing" | "reauth_required" | "revoked" | "transient" }
> {
  const res = await authedSatelliteFetch(
    "/satellite/config",
    { method: "GET" },
    opts
  );
  if (res.state !== "ok") {
    return {
      state:
        res.state === "disabled"
          ? "missing"
          : res.state === "paused"
            ? "transient"
            : res.state,
    };
  }
  if (!res.response.ok) {
    return { state: "transient" };
  }
  const parsed = RemoteSatelliteConfig.safeParse(
    await res.response.json().catch(() => null)
  );
  return parsed.success
    ? { config: parsed.data, state: "ok" }
    : { state: "transient" };
}

function takeByteBoundedScreenItems(spooled: readonly SpooledScreenItem[]): {
  count: number;
  items: SpooledScreenItem[];
} {
  const items: SpooledScreenItem[] = [];
  let bytes = 64;
  for (const item of spooled.slice(0, FLUSH_BATCH_MAX)) {
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (items.length > 0 && bytes + size > MAX_BATCH_BYTES) {
      break;
    }
    if (items.length === 0 && size > MAX_BATCH_BYTES) {
      const trimmed: SpooledScreenItem = {
        ...item,
        lines: item.lines.slice(0, 50),
      };
      items.push(trimmed);
      return { count: 1, items };
    }
    items.push(item);
    bytes += size;
  }
  return { count: items.length, items };
}

/**
 * Whether the host proved a lone capture can never be kept: too old or ahead of its clock, or refused by a host on this
 * very version. Any other refusal can be a version difference, and deleting on it would lose the capture.
 */
async function isProvenBadCapture(response: Response): Promise<boolean> {
  const parsed = z
    .object({ error: z.string(), version: z.string().optional() })
    .safeParse(await response.json().catch(() => null));
  return (
    response.status === 400 &&
    parsed.success &&
    (parsed.data.error === "invalid_timestamp" ||
      (parsed.data.error === "invalid_payload" &&
        parsed.data.version !== undefined &&
        parsed.data.version === readSatelliteAppVersion()))
  );
}

/**
 * Flushes one immutable pending batch of spooled screen-words items:
 * - Rechecks local enablement before uploading.
 * - Persists `pending-screen-batch.json` (`{ seq, items }`) before sending so crashes or lost responses retry the
 *   identical payload without discarding unsent captures or reusing a seq for different rows.
 * - Splits on 413/400. A lone rejected item is dropped only when `isProvenBadCapture`; otherwise it goes last.
 */
export async function flushScreenSpoolOnce(
  opts: {
    fetchFn?: SatelliteFetch;
    now?: () => Date;
    root?: string;
  } = {}
): Promise<
  | "disabled"
  | "empty"
  | "flushed"
  | "paused"
  | "reauth_required"
  | "revoked"
  | "transient"
> {
  const root = opts.root ?? SATELLITE_ROOT;
  const cfg = readSatelliteConfig(root);
  if (cfg?.collectors.screenWords !== true) {
    purgeScreenSpool(root);
    return "disabled";
  }
  if (cfg.paused === true) {
    return "paused";
  }
  const initialTok = readSatelliteToken(root);
  if (
    !initialTok ||
    (initialTok.origin !== undefined && initialTok.origin !== cfg.origin)
  ) {
    return "reauth_required";
  }
  const expected = { clientId: initialTok.clientId, origin: cfg.origin };
  let pending = readPendingScreenBatch(root);
  if (pending?.origin !== undefined && pending.origin !== cfg.origin) {
    // Drop cross-host pending batch rather than sending another host's queued text.
    clearPendingScreenBatch(root);
    pending = undefined;
  }
  if (!pending) {
    const spooled = readScreenSpool(root, cfg.origin);
    if (spooled.length === 0) {
      return "empty";
    }
    const { count, items } = takeByteBoundedScreenItems(spooled);
    const seq = readNextScreenSeq(root);
    pending = { items, origin: cfg.origin, seq };
    // Reserve `seq` durably BEFORE sending so even if the ack is lost and collection is disabled/purged,
    // re-enabling collection allocates `seq + 1` and never reuses an already-committed sequence.
    advanceScreenSeq(seq, root);
    writePendingScreenBatch(pending, root);
    dropScreenSpoolPrefix(count, root, cfg.origin);
  }
  const wireItems = pending.items.map(({ origin: _origin, ...rest }) => rest);
  const res = await authedSatelliteFetch(
    "/satellite/screen-words",
    {
      body: JSON.stringify({ items: wireItems, seq: pending.seq }),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
    { ...opts, collector: "screenWords", expected }
  );
  if (res.state === "disabled") {
    purgeScreenSpool(root);
    return "disabled";
  }
  if (res.state === "paused") {
    return "paused";
  }
  if (res.state !== "ok") {
    return res.state === "missing" ? "reauth_required" : res.state;
  }
  if (res.response.status === 409) {
    purgeScreenSpool(root);
    return "disabled";
  }
  if (res.response.status === 400 || res.response.status === 413) {
    if (pending.items.length > 1) {
      const mid = Math.floor(pending.items.length / 2);
      const firstHalf = pending.items.slice(0, mid);
      const rest = pending.items.slice(mid);
      // Persist the second half back to the spool BEFORE shrinking the pending batch so a crash never drops it.
      writeScreenSpool([...rest, ...readScreenSpool(root, cfg.origin)], root, {
        expectedOrigin: cfg.origin,
      });
      writePendingScreenBatch(
        { items: firstHalf, origin: cfg.origin, seq: pending.seq },
        root
      );
      return "transient";
    }
    const isBad = await isProvenBadCapture(res.response);
    // He may have turned screen words off or paired anew while the refusal was read: never bring purged words back.
    const still = checkPairingIdentity(expected, root, "screenWords");
    if (still === "disabled") {
      purgeScreenSpool(root);
      return "disabled";
    }
    if (still !== "ok") {
      return still === "paused" ? "paused" : "reauth_required";
    }
    if (readPendingScreenBatch(root)?.seq !== pending.seq) {
      return "transient";
    }
    if (!isBad) {
      // Last in the queue, before the pending copy goes: later captures pass, and this one is offered again.
      writeScreenSpool(
        [...readScreenSpool(root, cfg.origin), ...pending.items],
        root,
        { expectedOrigin: cfg.origin }
      );
      clearPendingScreenBatch(root);
      return "transient";
    }
    advanceScreenSeq(pending.seq, root);
    clearPendingScreenBatch(root);
    return "flushed";
  }
  if (!res.response.ok) {
    return "transient";
  }
  // Persist sequence advancement BEFORE clearing the pending batch so a crash between writes never reuses an acked seq.
  advanceScreenSeq(pending.seq, root);
  clearPendingScreenBatch(root);
  return "flushed";
}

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
 * Runs one bounded photos reconciliation pass on the satellite:
 * 1. Fetches primary config (respecting Photos enablement, `describeEnabled`, `from`, and pre-rendered `prompt`).
 * 2. Runs local `describePhotos()` only when `describeEnabled` is true, with explicit `since`, `prompt`, and
 *    satellite-local `photo-descriptions.sqlite`.
 * 3. Diffs local `Photos.sqlite` against `photo-sync-state.sqlite` to emit byte-bounded `upserts` and `removals`.
 * 4. Commits each chunk to `photo-sync-state.sqlite` ONLY after durable HTTP `200` ack.
 */
const DESCRIBED_CHECK_BATCH = 500;
const DESCRIBED_CHECK_MAX_BATCHES = 50;
/** Sentinel origin stored in `descriptions.model` for primary-owned photos (matched by `purgePrimarySentinelDescriptions`). */
const PRIMARY_SENTINEL = { origin: "primary" } as const;
const DescribedCheckReply = z.object({
  described: z.array(z.string()),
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
      if (upsertChunk.length > 0 && bytes + size > MAX_BATCH_BYTES) {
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
        bytes + size > MAX_BATCH_BYTES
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

/**
 * Spools one captured screen look bound strictly to the pairing `{ clientId, origin }` that supplied
 * `remoteScreenEnabled` and `leftOut` exclusions. Never re-reads a different host's origin.
 */
export function keepSatelliteScreenLook(
  look: Parameters<typeof isScreenLookExcluded>[0],
  leftOut: readonly string[],
  expected: { clientId: string; origin: string },
  {
    now = clock,
    root = SATELLITE_ROOT,
  }: { now?: () => Date; root?: string } = {}
): boolean {
  if (
    checkPairingIdentity(expected, root, "screenWords") !== "ok" ||
    readSatelliteToken(root)?.status !== "ok" ||
    isScreenLookExcluded(look, leftOut)
  ) {
    return false;
  }
  appendScreenSpool(
    {
      app: look.app,
      appName: look.appName,
      at: now().toISOString(),
      lines: look.lines,
      origin: expected.origin,
      title: look.title,
    },
    root
  );
  return true;
}

export async function detectSatelliteMissingPermissions(reads: {
  files: boolean;
  photos: boolean;
  screenWords: boolean;
}): Promise<("full_disk_access" | "screen_recording")[]> {
  const missing: ("full_disk_access" | "screen_recording")[] = [];
  if (reads.screenWords && hostPlatform.asksFullDiskAccess) {
    const helperPath = permissionsHelperPath();
    if (helperPath !== undefined) {
      try {
        const raw = await execOk([helperPath, "access", "status"]);
        const parsed = z
          .object({ screen_recording: z.string() })
          .safeParse(JSON.parse(raw));
        if (parsed.success && parsed.data.screen_recording !== "done") {
          missing.push("screen_recording");
        }
      } catch (error) {
        // Never fails the heartbeat, but never silent: unseen, a missing permission stops the words with no reason shown.
        log("run.error", { ...errorOf(error), step: "satellite.permissions" });
      }
    }
  }
  if ((reads.files || reads.photos) && hostPlatform.asksFullDiskAccess) {
    if (readFullDiskAccess() === "missing") {
      missing.push("full_disk_access");
    }
  }
  return missing;
}

let lastKnownSatelliteComputer:
  | Awaited<ReturnType<typeof hostPlatform.readHostComputer>>
  | undefined;

async function detectSatelliteHostComputer() {
  try {
    const detected = await hostPlatform.readHostComputer();
    lastKnownSatelliteComputer = detected;
    return detected;
  } catch {
    return lastKnownSatelliteComputer;
  }
}

function readSatelliteAppVersion(): string | undefined {
  return SATELLITE_VERSION.safeParse(process.env.LIFE_VERSION?.trim()).data;
}

const HOST_VERSION_FRESH_MS = 15 * MIN;
const UPDATING_LASTS_MS = 30 * MIN;

interface HelperVersionOpts {
  now?: () => Date;
  root?: string;
}

/** The version its host last said it runs, however long ago: what the owner's own check in the menu looks for. */
export function satelliteHostVersion(
  root = SATELLITE_ROOT
): string | undefined {
  const token = readSatelliteToken(root);
  const host = readHostVersion(root);
  // Also while its sign-in has to be renewed: it is still that host's helper.
  return token !== undefined && host?.clientId === token.clientId
    ? host.version
    : undefined;
}

/** What the host of this very pairing said in the last 15 minutes, while its update checks are on. */
function freshHostVersion({
  now = clock,
  root = SATELLITE_ROOT,
}: HelperVersionOpts): string | undefined {
  const token = readSatelliteToken(root);
  const host = readHostVersion(root);
  if (
    token?.status !== "ok" ||
    host?.clientId !== token.clientId ||
    !host.updates
  ) {
    return undefined;
  }
  const age = now().getTime() - Date.parse(host.at);
  return age >= 0 && age < HOST_VERSION_FRESH_MS ? host.version : undefined;
}

/** The one version this helper may install now: its host's, only when newer than its own. */
export function satelliteUpdateTo(
  opts: HelperVersionOpts = {}
): string | undefined {
  const own = readSatelliteAppVersion();
  const host = freshHostVersion(opts);
  return own !== undefined &&
    host !== undefined &&
    Bun.semver.order(host, own) === 1
    ? host
    : undefined;
}

/** The heartbeat's update fields: what Life.app reported for the current target, else what the versions say. */
function updateFieldsOf(opts: HelperVersionOpts) {
  const target = satelliteUpdateTo(opts);
  if (target === undefined) {
    const own = readSatelliteAppVersion();
    return own !== undefined && freshHostVersion(opts) === own
      ? { updateState: "current" as const }
      : {};
  }
  const clientId = readSatelliteToken(opts.root)?.clientId;
  const watch = readHelperFollow(opts.root);
  if (
    watch?.isStuck === true &&
    watch.clientId === clientId &&
    watch.target === target
  ) {
    return { availableVersion: target, updateState: "needsClick" as const };
  }
  const said = readHelperUpdateState(opts.root);
  const isCurrent =
    said?.target === target &&
    said.clientId === clientId &&
    (said.state !== "updating" ||
      (opts.now ?? clock)().getTime() - Date.parse(said.at) <
        UPDATING_LASTS_MS);
  return {
    availableVersion: target,
    updateState: isCurrent ? said.state : ("available" as const),
  };
}

/** Counts only acknowledged photos (excluding `__pending__`) within the current scan cutoff when known. */
export function countAcknowledgedPhotos(
  root = SATELLITE_ROOT,
  sinceIso?: string
): number {
  let count = 0;
  for (const entry of readSyncedPhotoHashes(root).values()) {
    if (entry.contentHash === "__pending__") {
      continue;
    }
    if (sinceIso !== undefined && entry.at < sinceIso) {
      continue;
    }
    count += 1;
  }
  return count;
}

export async function sendSatelliteHeartbeat(
  state: "awake" | "sleeping",
  opts: {
    fetchFn?: SatelliteFetch;
    hostComputer?: { hasScreen?: boolean; shape: "laptop" | "mini" };
    missingPermissions?: ("full_disk_access" | "screen_recording")[];
    name?: string;
    now?: () => Date;
    root?: string;
  } = {}
): Promise<"missing" | "ok" | "reauth_required" | "revoked" | "transient"> {
  const root = opts.root ?? SATELLITE_ROOT;
  const cfg = readSatelliteConfig(root);
  if (!cfg) {
    return "missing";
  }
  const rawName = (opts.name ?? (await detectFriendlyComputerName())).trim();
  const files = readFilesAccess(root).on;
  const missingPermissions =
    opts.missingPermissions ??
    (await detectSatelliteMissingPermissions({ ...cfg.collectors, files }));
  const hostComputer =
    opts.hostComputer ?? (await detectSatelliteHostComputer());
  const appVersion = readSatelliteAppVersion();
  const photosSynced = countAcknowledgedPhotos(root, cfg.photosSinceIso);
  const payload = {
    ...(appVersion !== undefined && { appVersion }),
    collectors: {
      photos: cfg.collectors.photos,
      screenWords: cfg.collectors.screenWords,
    },
    // Beside `collectors`, never in it: an older host refuses a collector it doesn't know.
    files,
    ...(hostComputer !== undefined && {
      hostComputer,
      shape: hostComputer.shape,
    }),
    missingPermissions,
    name: rawName === "" ? "Mac" : rawName.slice(0, 80),
    paused: cfg.paused === true,
    ...(cfg.photosTotal !== undefined && {
      photosSynced,
      photosTotal: cfg.photosTotal,
    }),
    state,
    ...updateFieldsOf({ now: opts.now, root }),
  } satisfies SatelliteHeartbeat;
  const clientId = readSatelliteToken(root)?.clientId;
  if (clientId === undefined) {
    return "missing";
  }
  const expected = { clientId, origin: cfg.origin };
  const res = await authedSatelliteFetch(
    "/satellite/heartbeat",
    {
      body: JSON.stringify(payload),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
    { expected, fetchFn: opts.fetchFn, now: opts.now, root }
  );
  if (res.state !== "ok") {
    return res.state === "disabled" || res.state === "paused"
      ? "transient"
      : res.state;
  }
  if (!res.response.ok) {
    return "transient";
  }
  const reply = SatelliteHeartbeatReply.safeParse(
    await res.response.json().catch(() => null)
  );
  // Paired again while the answer was read: it belongs to the pairing before.
  if (reply.success && checkPairingIdentity(expected, root) === "ok") {
    writeHostVersion(
      { ...reply.data, at: (opts.now ?? clock)().toISOString(), clientId },
      root
    );
  }
  return "ok";
}

/** Best-effort two-way switch sync (`POST /satellite/collect`) from the second Mac to the primary. */
export async function pushSatelliteCollect(
  collect: PendingCollect,
  opts: {
    fetchFn?: SatelliteFetch;
    now?: () => Date;
    root?: string;
  } = {}
): Promise<"missing" | "ok" | "reauth_required" | "revoked" | "transient"> {
  const res = await authedSatelliteFetch(
    "/satellite/collect",
    {
      body: JSON.stringify(collect),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
    opts
  );
  if (res.state !== "ok") {
    return res.state === "disabled" || res.state === "paused"
      ? "transient"
      : res.state;
  }
  return res.response.ok ? "ok" : "transient";
}

/** Best-effort remote unpair (`/satellite/unpair`) so the primary revokes this helper and resets satellite collectors. */
export async function sendSatelliteUnpair(
  opts: {
    fetchFn?: SatelliteFetch;
    now?: () => Date;
    root?: string;
  } = {}
): Promise<boolean> {
  const res = await authedSatelliteFetch(
    "/satellite/unpair",
    { method: "POST" },
    opts
  );
  return res.state === "ok" && res.response.ok;
}

/** Long-running satellite daemon loop (for `bun life satellite run` / LaunchAgent). */
export async function runSatelliteLoop(
  signal: AbortSignal,
  opts: {
    app?: LifeApp;
    fetchFn?: SatelliteFetch;
    now?: () => Date;
    root?: string;
  } = {}
): Promise<void> {
  const root = opts.root ?? SATELLITE_ROOT;
  const nowOf = opts.now ?? clock;
  const pairingNow = (): { clientId: string; origin: string } | undefined => {
    const c = readSatelliteConfig(root);
    const t = readSatelliteToken(root);
    if (!c || !t || (t.origin !== undefined && t.origin !== c.origin)) {
      return undefined;
    }
    return { clientId: t.clientId, origin: c.origin };
  };
  let activePairing: { clientId: string; origin: string } | undefined =
    pairingNow();
  const initialCfg = readSatelliteConfig(root);
  let remoteScreenEnabled =
    activePairing !== undefined &&
    initialCfg?.remoteScreenEnabled === true &&
    initialCfg.remoteExcludedApps !== undefined;
  let lastPhotosActive =
    initialCfg?.collectors.photos === true && initialCfg.paused !== true;
  let excludedApps: string[] =
    activePairing !== undefined ? (initialCfg?.remoteExcludedApps ?? []) : [];
  let backoffMs = FLUSH_BASE_MS;
  let nextPhotoAt = 0;

  const samePairing = (
    a: { clientId: string; origin: string } | undefined,
    b: { clientId: string; origin: string } | undefined
  ) => a?.origin === b?.origin && a?.clientId === b?.clientId;

  const resetIfPairingChanged = () => {
    const current = pairingNow();
    if (!samePairing(current, activePairing)) {
      remoteScreenEnabled = false;
      excludedApps = [];
      activePairing = current;
    }
  };

  const refreshConfig = async () => {
    resetIfPairingChanged();
    const pairingBefore = activePairing;
    const beforeCfg = readSatelliteConfig(root);
    if (beforeCfg?.pendingCollect !== undefined) {
      const pushed = await pushSatelliteCollect(beforeCfg.pendingCollect, opts);
      if (pushed === "ok") {
        const afterPush = readSatelliteConfig(root);
        if (
          afterPush &&
          JSON.stringify(afterPush.pendingCollect) ===
            JSON.stringify(beforeCfg.pendingCollect)
        ) {
          const { pendingCollect: _, ...rest } = afterPush;
          writeSatelliteConfig(rest, root);
        }
      } else if (pushed === "revoked" || pushed === "reauth_required") {
        return pushed;
      } else {
        return "transient" as const;
      }
    }
    const res = await fetchSatelliteConfig(opts);
    if (
      res.state === "ok" &&
      pairingBefore !== undefined &&
      samePairing(pairingNow(), pairingBefore)
    ) {
      remoteScreenEnabled = res.config.screen.enabled;
      excludedApps = res.config.screen.excludedApps;
      const current = readSatelliteConfig(root);
      if (current && current.pendingCollect === undefined) {
        const nextPhotos = res.config.photos.enabled;
        const nextScreen = res.config.screen.enabled;
        const nextPaused = res.config.paused ?? current.paused === true;
        const nextHostName = res.config.name ?? current.hostName;
        if (
          current.collectors.photos !== nextPhotos ||
          current.collectors.screenWords !== nextScreen ||
          (current.paused === true) !== nextPaused ||
          current.hostName !== nextHostName ||
          current.remoteScreenEnabled !== nextScreen ||
          JSON.stringify(current.remoteExcludedApps ?? []) !==
            JSON.stringify(res.config.screen.excludedApps)
        ) {
          writeSatelliteConfig(
            {
              ...current,
              collectors: {
                photos: nextPhotos,
                screenWords: nextScreen,
              },
              ...(nextHostName !== undefined && { hostName: nextHostName }),
              paused: nextPaused,
              remoteExcludedApps: res.config.screen.excludedApps,
              remoteScreenEnabled: nextScreen,
            },
            root
          );
          if (!nextScreen) {
            purgeScreenSpool(root);
          }
        }
        const nextPhotosActive = nextPhotos && !nextPaused;
        if (nextPhotosActive && !lastPhotosActive) {
          nextPhotoAt = 0;
        }
        lastPhotosActive = nextPhotosActive;
      }
      return "ok" as const;
    }
    if (!samePairing(pairingNow(), pairingBefore)) {
      resetIfPairingChanged();
    }
    return res.state;
  };

  let wasReached = (await refreshConfig()) === "ok";

  const isScreenActiveNow = () => {
    resetIfPairingChanged();
    const c = readSatelliteConfig(root);
    return (
      activePairing !== undefined &&
      remoteScreenEnabled &&
      c?.collectors.screenWords === true &&
      c.paused !== true &&
      readSatelliteToken(root)?.status === "ok"
    );
  };

  const screenTask = screenWords({
    excluded: () => excludedApps,
    isOn: isScreenActiveNow,
    isPaused: () => false,
    keep: (look, leftOut) => {
      if (!isScreenActiveNow() || activePairing === undefined) {
        return;
      }
      keepSatelliteScreenLook(look, leftOut, activePairing, {
        now: nowOf,
        root,
      });
    },
    recordStatus: false,
  });

  const controller = new AbortController();
  signal.addEventListener("abort", () => controller.abort(), { once: true });

  const screenLoop = screenTask
    .run(controller.signal)
    .catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "satellite.screen" });
    });

  let nextHeartbeatAt = 0;
  let nextLifeAppAt = 0;
  let nextFlushAt = 0;
  let photoPassInFlight: Promise<void> | undefined;
  let nextConfigAt = nowOf().getTime() + CONFIG_EVERY_MS;
  const launchPhotoPass = () => {
    photoPassInFlight = syncPhotosPass(opts)
      .then((photoRes) => {
        if (
          photoRes.state === "revoked" ||
          photoRes.state === "reauth_required"
        ) {
          log("run.error", {
            error: photoRes.state,
            step: "satellite.stopped",
          });
          controller.abort();
        }
      })
      .catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "satellite.photos" });
      })
      .finally(() => {
        photoPassInFlight = undefined;
      });
  };
  try {
    while (!controller.signal.aborted) {
      const t = nowOf().getTime();
      if (t >= nextConfigAt) {
        const cfgState = await refreshConfig();
        nextConfigAt = t + CONFIG_EVERY_MS;
        if (cfgState === "revoked" || cfgState === "reauth_required") {
          log("run.error", { error: cfgState, step: "satellite.stopped" });
          controller.abort();
          break;
        }
        // Back after a gap, as when it restarts on an update: ask its version now, not at the next heartbeat.
        const isReached = cfgState === "ok";
        if (isReached && !wasReached) {
          nextHeartbeatAt = 0;
        }
        wasReached = isReached;
      }
      if (t >= nextFlushAt) {
        const flush = await flushScreenSpoolOnce(opts);
        if (flush === "revoked" || flush === "reauth_required") {
          log("run.error", { error: flush, step: "satellite.stopped" });
          controller.abort();
          break;
        }
        if (flush === "disabled") {
          remoteScreenEnabled = false;
          backoffMs = FLUSH_BASE_MS;
        } else if (flush === "transient") {
          backoffMs = Math.min(backoffMs * 2, FLUSH_MAX_BACKOFF_MS);
        } else {
          backoffMs = FLUSH_BASE_MS;
        }
        nextFlushAt = nowOf().getTime() + backoffMs;
      }
      if (t >= nextHeartbeatAt) {
        nextHeartbeatAt = t + HEARTBEAT_EVERY_MS;
        await sendSatelliteHeartbeat("awake", opts).catch((error: unknown) => {
          log("run.error", {
            ...errorOf(error),
            step: "satellite.heartbeat",
          });
        });
      }
      const loopCfg = readSatelliteConfig(root);
      if (t >= nextLifeAppAt) {
        nextLifeAppAt = t + LIFE_APP_EVERY_MS;
        await lookAfterLifeApp({
          app: opts.app ?? LIFE_APP,
          now: nowOf,
          readTarget: () =>
            readSatelliteConfig(root)?.paused === true
              ? undefined
              : satelliteUpdateTo({ now: nowOf, root }),
          root,
        }).catch((error: unknown) => {
          log("run.error", { ...errorOf(error), step: "satellite.lifeApp" });
        });
      }
      if (
        loopCfg?.collectors.photos === true &&
        loopCfg.paused !== true &&
        t >= nextPhotoAt &&
        photoPassInFlight === undefined
      ) {
        nextPhotoAt = t + PHOTOS_EVERY_MS;
        launchPhotoPass();
      }
      const nextWakeAt = Math.min(nextConfigAt, nextFlushAt);
      const sleepMs = Math.max(
        250,
        Math.min(CONFIG_EVERY_MS, nextWakeAt - nowOf().getTime())
      );
      await Bun.sleep(sleepMs);
    }
  } finally {
    controller.abort();
    await sendSatelliteHeartbeat("sleeping", opts).catch((error: unknown) => {
      log("run.error", {
        ...errorOf(error),
        step: "satellite.heartbeat",
      });
    });
    await Promise.allSettled([screenLoop, photoPassInFlight]);
  }
}
