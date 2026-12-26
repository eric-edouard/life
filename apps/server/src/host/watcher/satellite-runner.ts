import { z } from "zod";

import { clock, daysBefore, MIN, SECOND } from "../../core/clock";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { SOURCES } from "../../memory/units/sources";
import type { SatellitePhotoItem } from "../../sources/photos/satellite-photos";
import {
  MAX_SATELLITE_PHOTO_REMOVALS,
  MAX_SATELLITE_PHOTO_UPSERTS,
} from "../../sources/photos/satellite-photos";
import {
  isScreenLookExcluded,
  screenWords,
} from "../processes/remember-screen";
import { describePhotos } from "./describe-photos";
import type { SatelliteFetch, SpooledScreenItem } from "./satellite-store";
import {
  advanceScreenSeq,
  appendScreenSpool,
  clearPendingScreenBatch,
  commitPhotoSyncBatch,
  dropScreenSpoolPrefix,
  ensureValidAccessToken,
  purgeScreenSpool,
  readNextScreenSeq,
  readPendingScreenBatch,
  readSatelliteConfig,
  readSatelliteToken,
  readScreenSpool,
  readSyncedPhotoHashes,
  SATELLITE_ROOT,
  satellitePaths,
  writePendingScreenBatch,
} from "./satellite-store";

// MacBook Satellite runner: executes `screen-words` (reusing `remember-screen.ts`'s `screenWords({ keep, recordStatus: false })`
// and pre-spool privacy filtering via `isScreenLookExcluded`) and `photos` (+ local Qwen `describePhotos()` with
// injected `since`, `prompt`, and satellite-local `descriptions` path), flushing byte-bounded batches over HTTPS.

const FLUSH_BATCH_MAX = 50;
/** Stay comfortably under the gateway's 256 KiB body limit. */
const MAX_BATCH_BYTES = 200 * 1024;
const FLUSH_BASE_MS = 5 * SECOND;
const FLUSH_MAX_BACKOFF_MS = 5 * MIN;
const PHOTOS_EVERY_MS = 10 * MIN;
const HTTP_TIMEOUT_MS = 15 * SECOND;

const RemoteSatelliteConfig = z.object({
  photos: z.object({
    describeEnabled: z.boolean().optional(),
    enabled: z.boolean(),
    from: z.string().optional(),
    prompt: z.string().optional(),
  }),
  screen: z.object({
    enabled: z.boolean(),
    excludedApps: z.array(z.string()),
  }),
});
export type RemoteSatelliteConfig = z.infer<typeof RemoteSatelliteConfig>;

type AuthedFetchOutcome =
  | { response: Response; state: "ok" }
  | { state: "missing" | "reauth_required" | "revoked" | "transient" };

async function authedSatelliteFetch(
  path: string,
  init: RequestInit,
  {
    fetchFn = fetch,
    now = clock,
    root = SATELLITE_ROOT,
  }: { fetchFn?: SatelliteFetch; now?: () => Date; root?: string } = {}
): Promise<AuthedFetchOutcome> {
  const cfg = readSatelliteConfig(root);
  if (!cfg) {
    return { state: "missing" };
  }
  const url = `${cfg.origin.replace(/\/$/, "")}${path}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const tok = await ensureValidAccessToken({
      fetchFn,
      forceRefresh: attempt === 1,
      now,
      root,
    });
    if (tok.state !== "ok") {
      return { state: tok.state };
    }
    let res: Response;
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${tok.accessToken}`);
    try {
      res = await fetchFn(url, {
        ...init,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
    } catch {
      return { state: "transient" };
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
    return { state: res.state };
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
 * Flushes one immutable pending batch of spooled screen-words items:
 * - Rechecks local enablement before uploading.
 * - Persists `pending-screen-batch.json` (`{ seq, items }`) before sending so crashes or lost responses retry the
 *   identical payload without discarding unsent captures or reusing a seq for different rows.
 * - Splits on 413/400 (and drops a single poison/expired item) so later captures are never starved.
 */
export async function flushScreenSpoolOnce(
  opts: {
    fetchFn?: SatelliteFetch;
    now?: () => Date;
    root?: string;
  } = {}
): Promise<
  "disabled" | "empty" | "flushed" | "reauth_required" | "revoked" | "transient"
> {
  const root = opts.root ?? SATELLITE_ROOT;
  const cfg = readSatelliteConfig(root);
  if (cfg?.collectors.screenWords !== true) {
    purgeScreenSpool(root);
    return "disabled";
  }
  let pending = readPendingScreenBatch(root);
  if (!pending) {
    const spooled = readScreenSpool(root);
    if (spooled.length === 0) {
      return "empty";
    }
    const { count, items } = takeByteBoundedScreenItems(spooled);
    const seq = readNextScreenSeq(root);
    pending = { items, seq };
    writePendingScreenBatch(pending, root);
    dropScreenSpoolPrefix(count, root);
  }
  const res = await authedSatelliteFetch(
    "/satellite/screen-words",
    {
      body: JSON.stringify({ items: pending.items, seq: pending.seq }),
      headers: { "content-type": "application/json" },
      method: "POST",
    },
    opts
  );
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
      writePendingScreenBatch({ items: firstHalf, seq: pending.seq }, root);
      for (const item of rest) {
        appendScreenSpool(item, root);
      }
      return "transient";
    }
    clearPendingScreenBatch(root);
    advanceScreenSeq(pending.seq, root);
    return "flushed";
  }
  if (!res.response.ok) {
    return "transient";
  }
  clearPendingScreenBatch(root);
  advanceScreenSeq(pending.seq, root);
  return "flushed";
}

const photoHashOf = (item: SatellitePhotoItem): string =>
  digest("sha256", JSON.stringify(item), 32);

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
  state: "disabled" | "ok" | "reauth_required" | "revoked" | "transient";
  upserted: number;
}> {
  const root = opts.root ?? SATELLITE_ROOT;
  const cfg = readSatelliteConfig(root);
  if (cfg?.collectors.photos !== true) {
    return { removed: 0, state: "disabled", upserted: 0 };
  }
  const remote = await fetchSatelliteConfig(opts);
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
    await (opts.describe ?? describePhotos)(from, {
      descriptions: paths.photoDescriptions,
      ...(opts.library === undefined ? {} : { library: opts.library }),
      prompt: remote.config.photos.prompt,
      since,
    });
  }

  const readItems =
    opts.readItems ??
    ((
      s: Date,
      o?: { descriptions?: string; library?: string; prompt?: string }
    ) =>
      SOURCES.find((src) => src.photos)?.photos?.readSatelliteItems(s, o) ??
      []);
  const currentItems = readItems(since, {
    descriptions: paths.photoDescriptions,
    ...(opts.library === undefined ? {} : { library: opts.library }),
  });
  const previous = readSyncedPhotoHashes(root);
  const seen = new Set<string>();
  const toUpsert: { contentHash: string; item: SatellitePhotoItem }[] = [];
  for (const item of currentItems) {
    seen.add(item.uuid);
    const contentHash = photoHashOf(item);
    const prev = previous.get(item.uuid);
    if (!prev || prev.contentHash !== contentHash) {
      toUpsert.push({ contentHash, item });
    }
  }
  const toRemove = [...previous.keys()].filter((uuid) => !seen.has(uuid));

  let upserted = 0;
  let removed = 0;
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
    const res = await authedSatelliteFetch(
      "/satellite/photos",
      {
        body: JSON.stringify({
          removals: removalChunk,
          upserts: upsertChunk.map((u) => u.item),
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
      opts
    );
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
    if (!res.response.ok) {
      return { removed, state: "transient", upserted };
    }
    commitPhotoSyncBatch(
      upsertChunk.map((u) => ({
        at: u.item.at,
        contentHash: u.contentHash,
        uuid: u.item.uuid,
      })),
      removalChunk,
      root
    );
    upserted += upsertChunk.length;
    removed += removalChunk.length;
  }
  return { removed, state: "ok", upserted };
}

/** Long-running satellite daemon loop (for `bun life satellite run` / LaunchAgent). */
export async function runSatelliteLoop(
  signal: AbortSignal,
  opts: {
    fetchFn?: SatelliteFetch;
    now?: () => Date;
    root?: string;
  } = {}
): Promise<void> {
  const root = opts.root ?? SATELLITE_ROOT;
  const nowOf = opts.now ?? clock;
  let remoteScreenEnabled = false;
  let excludedApps: string[] = [];
  let backoffMs = FLUSH_BASE_MS;

  const refreshConfig = async () => {
    const res = await fetchSatelliteConfig(opts);
    if (res.state === "ok") {
      remoteScreenEnabled = res.config.screen.enabled;
      excludedApps = res.config.screen.excludedApps;
      return "ok" as const;
    }
    return res.state;
  };

  await refreshConfig();

  const isScreenActiveNow = () =>
    remoteScreenEnabled &&
    readSatelliteConfig(root)?.collectors.screenWords === true &&
    readSatelliteToken(root)?.status === "ok";

  const screenTask = screenWords({
    excluded: () => excludedApps,
    isOn: isScreenActiveNow,
    isPaused: () => false,
    keep: (look, leftOut) => {
      if (!isScreenActiveNow() || isScreenLookExcluded(look, leftOut)) {
        return;
      }
      appendScreenSpool(
        {
          app: look.app,
          appName: look.appName,
          at: nowOf().toISOString(),
          lines: look.lines,
          title: look.title,
        },
        root
      );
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

  let nextPhotoAt = 0;
  let photoPassInFlight: Promise<void> | undefined;
  let nextConfigAt = nowOf().getTime() + MIN;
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
        nextConfigAt = t + MIN;
        if (cfgState === "revoked" || cfgState === "reauth_required") {
          log("run.error", { error: cfgState, step: "satellite.stopped" });
          controller.abort();
          break;
        }
      }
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
      if (t >= nextPhotoAt && photoPassInFlight === undefined) {
        nextPhotoAt = t + PHOTOS_EVERY_MS;
        launchPhotoPass();
      }
      await Bun.sleep(backoffMs);
    }
  } finally {
    controller.abort();
    await Promise.allSettled([screenLoop, photoPassInFlight]);
  }
}
