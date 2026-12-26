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
import { screenWords } from "../processes/remember-screen";
import { describePhotos } from "./describe-photos";
import type { SatelliteFetch } from "./satellite-store";
import {
  advanceScreenSeq,
  appendScreenSpool,
  commitPhotoSyncBatch,
  dropScreenSpoolPrefix,
  ensureValidAccessToken,
  purgeScreenSpool,
  readNextScreenSeq,
  readSatelliteConfig,
  readScreenSpool,
  readSyncedPhotoHashes,
  SATELLITE_ROOT,
  satellitePaths,
} from "./satellite-store";

// MacBook Satellite runner: executes `screen-words` (reusing `remember-screen.ts`'s `screenWords({ keep, recordStatus: false })`)
// and `photos` (+ local Qwen `describePhotos()` with injected `since`, `prompt`, and satellite-local `descriptions` path),
// flushing bounded batches to the primary Life host over HTTPS Bearer OAuth.

const FLUSH_BATCH_MAX = 50;
const FLUSH_BASE_MS = 5 * SECOND;
const FLUSH_MAX_BACKOFF_MS = 5 * MIN;
const PHOTOS_EVERY_MS = 10 * MIN;
const HTTP_TIMEOUT_MS = 15 * SECOND;

const RemoteSatelliteConfig = z.object({
  photos: z.object({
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

/** Flushes one bounded batch of spooled screen-words items; returns next action state. */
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
  const spooled = readScreenSpool(root);
  if (spooled.length === 0) {
    return "empty";
  }
  const batch = spooled.slice(0, FLUSH_BATCH_MAX);
  const seq = readNextScreenSeq(root);
  const res = await authedSatelliteFetch(
    "/satellite/screen-words",
    {
      body: JSON.stringify({ items: batch, seq }),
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
  if (!res.response.ok) {
    return "transient";
  }
  dropScreenSpoolPrefix(batch.length, root);
  advanceScreenSeq(seq, root);
  return "flushed";
}

const photoHashOf = (item: SatellitePhotoItem): string =>
  digest("sha256", JSON.stringify(item), 32);

/**
 * Runs one bounded photos reconciliation pass on the satellite:
 * 1. Fetches primary config (respecting Photos enablement, `from`, and pre-rendered `prompt`).
 * 2. Runs local `describePhotos()` with explicit `since`, `prompt`, and satellite-local `photo-descriptions.sqlite`.
 * 3. Diffs local `Photos.sqlite` against `photo-sync-state.sqlite` to emit `upserts` (new/changed) and `removals`.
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
  const from =
    cfg.photosFrom ??
    remote.config.photos.from ??
    daysBefore(
      30,
      (opts.now ?? clock)().toISOString().split("T")[0] ?? "2026-01-01"
    );
  const since = new Date(`${from}T00:00:00.000Z`);
  const paths = satellitePaths(root);

  if (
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
  for (
    let i = 0;
    i < toUpsert.length || i === 0;
    i += MAX_SATELLITE_PHOTO_UPSERTS
  ) {
    const upsertChunk = toUpsert.slice(i, i + MAX_SATELLITE_PHOTO_UPSERTS);
    const removalChunk =
      i === 0 ? toRemove.slice(0, MAX_SATELLITE_PHOTO_REMOVALS) : [];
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
  for (
    let j = MAX_SATELLITE_PHOTO_REMOVALS;
    j < toRemove.length;
    j += MAX_SATELLITE_PHOTO_REMOVALS
  ) {
    const removalChunk = toRemove.slice(j, j + MAX_SATELLITE_PHOTO_REMOVALS);
    const res = await authedSatelliteFetch(
      "/satellite/photos",
      {
        body: JSON.stringify({ removals: removalChunk, upserts: [] }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
      opts
    );
    if (res.state !== "ok" || !res.response.ok) {
      return {
        removed,
        state:
          res.state === "ok"
            ? res.response.status === 409
              ? "disabled"
              : "transient"
            : res.state === "missing"
              ? "reauth_required"
              : res.state,
        upserted,
      };
    }
    commitPhotoSyncBatch([], removalChunk, root);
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
  let screenEnabled = false;
  let excludedApps: string[] = [];
  let backoffMs = FLUSH_BASE_MS;

  const refreshConfig = async () => {
    const res = await fetchSatelliteConfig(opts);
    if (res.state === "ok") {
      screenEnabled =
        res.config.screen.enabled &&
        (readSatelliteConfig(root)?.collectors.screenWords ?? false);
      excludedApps = res.config.screen.excludedApps;
      return "ok" as const;
    }
    return res.state;
  };

  await refreshConfig();

  const screenTask = screenWords({
    excluded: () => excludedApps,
    isOn: () => screenEnabled,
    isPaused: () => false,
    keep: (look) => {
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
  let nextConfigAt = nowOf().getTime() + MIN;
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
        screenEnabled = false;
        backoffMs = FLUSH_BASE_MS;
      } else if (flush === "transient") {
        backoffMs = Math.min(backoffMs * 2, FLUSH_MAX_BACKOFF_MS);
      } else {
        backoffMs = FLUSH_BASE_MS;
      }
      if (t >= nextPhotoAt) {
        const photoRes = await syncPhotosPass(opts);
        nextPhotoAt = t + PHOTOS_EVERY_MS;
        if (
          photoRes.state === "revoked" ||
          photoRes.state === "reauth_required"
        ) {
          log("run.error", {
            error: photoRes.state,
            step: "satellite.stopped",
          });
          controller.abort();
          break;
        }
      }
      await Bun.sleep(backoffMs);
    }
  } finally {
    controller.abort();
    await screenLoop;
  }
}
