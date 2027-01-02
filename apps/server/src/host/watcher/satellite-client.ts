import { z } from "zod";

import { clock, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { permissionsHelperPath } from "../../core/platform";
import { execOk } from "../../core/proc";
import {
  RemoteSatelliteConfig,
  SATELLITE_VERSION,
  SatelliteHeartbeatReply,
} from "../../wire/host-computer";
import type { SatelliteHeartbeat } from "../../wire/host-computer";
import { detectFriendlyComputerName } from "../connector/satellite-pair-key";
import { hostPlatform } from "../platform/host-platform";
import { readFullDiskAccess } from "../platform/mac-access";
import type { PendingCollect, SatelliteFetch } from "./satellite-store";
import {
  ensureValidAccessToken,
  readFilesAccess,
  readHelperFollow,
  readHelperUpdateState,
  readHostVersion,
  readSatelliteConfig,
  readSatelliteToken,
  readSyncedPhotoHashes,
  SATELLITE_ROOT,
  writeHostVersion,
} from "./satellite-store";

/** Stay comfortably under the gateway's 256 KiB body limit. */
export const MAX_SATELLITE_BATCH_BYTES = 200 * 1024;
const HTTP_TIMEOUT_MS = 15 * SECOND;
const HOST_VERSION_FRESH_MS = 15 * MIN;
const UPDATING_LASTS_MS = 30 * MIN;

export type AuthedFetchOutcome =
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

export type PairingCheck = "disabled" | "missing" | "ok" | "paused";

export function checkPairingIdentity(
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

export function readSatelliteAppVersion(): string | undefined {
  return SATELLITE_VERSION.safeParse(process.env.LIFE_VERSION?.trim()).data;
}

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
