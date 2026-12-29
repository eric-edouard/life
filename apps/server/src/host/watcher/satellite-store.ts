import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { APP_MACHINE_DIR } from "../../core/platform";
import { writePrivate } from "../../core/secret";
import { openReadOnly, openWritable } from "../../core/sqlite";
import { purgePrimarySentinelDescriptions } from "../../sources/photos/photos-satellite";
import { satelliteConfigPath } from "../platform/host-role";

// Isolated satellite storage under `APP_MACHINE_DIR/satellite/` (mode 0700): config, OAuth tokens (0600),
// bounded screen-words spool, monotonic batch sequence, and photo sync state. Never touches parked host state.

export const SATELLITE_ROOT = join(APP_MACHINE_DIR, "satellite");
export const MAX_SPOOL_ITEMS = 2000;
export const MAX_SPOOL_BYTES = 5 * 1024 * 1024;
const REFRESH_SKEW_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;

export const PendingCollect = z
  .object({
    paused: z.boolean().optional(),
    photos: z.boolean().optional(),
    screenWords: z.boolean().optional(),
  })
  .strict();
export type PendingCollect = z.infer<typeof PendingCollect>;

export const SatelliteConfig = z
  .object({
    collectors: z
      .object({
        photos: z.boolean().default(true),
        screenWords: z.boolean().default(true),
      })
      .default({ photos: true, screenWords: true }),
    hostName: z.string().min(1).max(80).optional(),
    origin: z.url({ protocol: /^https$/ }),
    paused: z.boolean().optional(),
    pendingCollect: PendingCollect.optional(),
    photosFrom: z.iso.date().optional(),
    photosSinceIso: z.string().optional(),
    photosTotal: z.number().int().nonnegative().optional(),
    remoteExcludedApps: z.array(z.string()).optional(),
    remoteScreenEnabled: z.boolean().optional(),
  })
  .strict();
export type SatelliteConfig = z.infer<typeof SatelliteConfig>;

export const SatelliteToken = z
  .object({
    accessToken: z.string().min(1),
    clientId: z.string().min(1),
    expiresAt: z.number().int(),
    origin: z.url({ protocol: /^https$/ }).optional(),
    refreshToken: z.string().min(1),
    status: z.enum(["ok", "reauth_required"]).default("ok"),
  })
  .strict();
export type SatelliteToken = z.infer<typeof SatelliteToken>;

const SpooledScreenItemSchema = z.object({
  app: z.string(),
  appName: z.string(),
  at: z.string(),
  lines: z.array(z.string()),
  origin: z.string().optional(),
  title: z.string(),
});
export type SpooledScreenItem = z.infer<typeof SpooledScreenItemSchema>;

const RefreshTokenReply = z.object({
  access_token: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
  expires_in: z.number().optional(),
  refresh_token: z.string().optional(),
});

export const SATELLITE_VERSION = z
  .string()
  .max(32)
  .regex(/^\d+\.\d+\.\d+$/u);

/** What the host said at the last heartbeat: its version, and whether its own update checks are on. */
const HostVersion = z.object({
  at: z.iso.datetime(),
  clientId: z.string().min(1),
  updates: z.boolean(),
  version: SATELLITE_VERSION,
});
export type HostVersion = z.infer<typeof HostVersion>;

/** What Life.app on this helper last said about updating to `target`, the version of the host paired as `clientId`. */
const HelperUpdateState = z.object({
  at: z.iso.datetime(),
  clientId: z.string().min(1),
  state: z.enum(["available", "needsClick", "updating"]),
  target: SATELLITE_VERSION,
});
export type HelperUpdateState = z.infer<typeof HelperUpdateState>;

/** The collector's watch over Life.app while an update to `target` is due (`stepHelperFollow`), kept across its restarts. */
const HelperFollow = z.object({
  clientId: z.string().min(1),
  /** No word from Life, and opening it is no use: the host's phone says it needs a click there. */
  isStuck: z.boolean(),
  lookedAt: z.iso.datetime(),
  opens: z.number().int().nonnegative(),
  /** Since when Life could have acted: the update came due, this Mac woke, or the collector opened Life. */
  since: z.iso.datetime(),
  target: SATELLITE_VERSION,
});
export type HelperFollow = z.infer<typeof HelperFollow>;

/**
 * Whether his host may read this Mac's files: his choice on this Mac for the pairing `clientId`, `paused` by his Pause here.
 * Written only by commands run on this Mac, never from anything the host says: the host's resume leaves it paused.
 */
const FilesSwitch = z.object({
  clientId: z.string().min(1),
  on: z.boolean(),
  paused: z.boolean(),
});

export const PendingScreenBatchSchema = z.object({
  items: z.array(SpooledScreenItemSchema),
  origin: z.string().optional(),
  seq: z.number().int().positive(),
});
export type PendingScreenBatch = z.infer<typeof PendingScreenBatchSchema>;

export const satellitePaths = (root = SATELLITE_ROOT) => ({
  config: satelliteConfigPath(root),
  files: join(root, "files.json"),
  helperFollow: join(root, "helper-follow.json"),
  hostVersion: join(root, "host-version.json"),
  logDir: join(root, "log"),
  pendingScreenBatch: join(root, "pending-screen-batch.json"),
  photoDescriptions: join(root, "photo-descriptions.sqlite"),
  photoSyncDb: join(root, "photo-sync-state.sqlite"),
  root,
  screenSpool: join(root, "screen-spool.jsonl"),
  seq: join(root, "screen-seq.json"),
  token: join(root, "token.json"),
  updateState: join(root, "update-state.json"),
});

// Files of their own, never `config.json`: a heartbeat's answer must not overwrite a switch or a new pairing.
export const readHostVersion = (root = SATELLITE_ROOT) =>
  HostVersion.safeParse(readJson<unknown>(satellitePaths(root).hostVersion))
    .data;
export const writeHostVersion = (value: HostVersion, root = SATELLITE_ROOT) =>
  writeJson(satellitePaths(root).hostVersion, value);
export const readHelperUpdateState = (root = SATELLITE_ROOT) =>
  HelperUpdateState.safeParse(
    readJson<unknown>(satellitePaths(root).updateState)
  ).data;
export const writeHelperUpdateState = (
  value: HelperUpdateState,
  root = SATELLITE_ROOT
) => writeJson(satellitePaths(root).updateState, value);

export const readHelperFollow = (root = SATELLITE_ROOT) =>
  HelperFollow.safeParse(readJson<unknown>(satellitePaths(root).helperFollow))
    .data;
export const writeHelperFollow = (value: HelperFollow, root = SATELLITE_ROOT) =>
  writeJson(satellitePaths(root).helperFollow, value);

export function readSatelliteConfig(
  root = SATELLITE_ROOT
): SatelliteConfig | undefined {
  const raw = readJson<unknown>(satellitePaths(root).config);
  if (raw === undefined) {
    return undefined;
  }
  const parsed = SatelliteConfig.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

const readFilesSwitch = (root: string) =>
  FilesSwitch.safeParse(readJson<unknown>(satellitePaths(root).files)).data;

/** Changes the files switch of the pairing now on this Mac; one given to an earlier pairing counts as off. */
export function changeFilesSwitch(
  change: { on?: boolean; paused?: boolean },
  root = SATELLITE_ROOT
): void {
  const clientId = readSatelliteToken(root)?.clientId;
  if (clientId === undefined) {
    return;
  }
  const kept = readFilesSwitch(root);
  writeJson(satellitePaths(root).files, {
    ...(kept?.clientId === clientId ? kept : { on: false, paused: false }),
    ...change,
    clientId,
  });
}

/**
 * The files switch now: `on` as he sees it, and `clientId`, the pairing that may read this Mac's files at this moment (none
 * while off, paused here or by the host, unpaired or signed out). A host's resume after his Pause here reads as off.
 */
export function readFilesAccess(root = SATELLITE_ROOT): {
  clientId?: string;
  on: boolean;
} {
  const kept = readFilesSwitch(root);
  const cfg = readSatelliteConfig(root);
  const token = readSatelliteToken(root);
  if (!cfg || kept?.on !== true || token?.clientId !== kept.clientId) {
    return { on: false };
  }
  if (cfg.paused === true) {
    return { on: true };
  }
  return kept.paused || token.status !== "ok"
    ? { on: !kept.paused }
    : { clientId: kept.clientId, on: true };
}

function purgeCrossHostSyncState(root: string): void {
  const p = satellitePaths(root);
  rmSync(p.token, { force: true });
  rmSync(p.screenSpool, { force: true });
  rmSync(p.pendingScreenBatch, { force: true });
  rmSync(p.seq, { force: true });
  rmSync(p.photoSyncDb, { force: true });
  rmSync(`${p.photoSyncDb}-wal`, { force: true });
  rmSync(`${p.photoSyncDb}-shm`, { force: true });
  purgePrimarySentinelDescriptions(p.photoDescriptions);
}

export function writeSatelliteConfig(
  config: SatelliteConfig,
  root = SATELLITE_ROOT
): void {
  const p = satellitePaths(root);
  const parsed = SatelliteConfig.parse(config);
  const prev = readSatelliteConfig(root);
  if (prev !== undefined && prev.origin !== parsed.origin) {
    // Switching to a different primary host must never leak queued screen text or suppress photos the new host never received.
    purgeCrossHostSyncState(root);
  }
  mkdirSync(p.root, { mode: 0o700, recursive: true });
  writeJson(p.config, parsed);
}

export function readSatelliteToken(
  root = SATELLITE_ROOT
): SatelliteToken | undefined {
  const p = satellitePaths(root);
  if (!existsSync(p.token)) {
    return undefined;
  }
  try {
    const parsed = SatelliteToken.safeParse(
      JSON.parse(readFileSync(p.token, "utf8"))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function writeSatelliteToken(
  token: SatelliteToken,
  root = SATELLITE_ROOT
): void {
  const p = satellitePaths(root);
  mkdirSync(p.root, { mode: 0o700, recursive: true });
  writePrivate(
    p.token,
    `${JSON.stringify(SatelliteToken.parse(token), null, 2)}\n`
  );
}

export function purgeScreenSpool(root = SATELLITE_ROOT): void {
  const p = satellitePaths(root);
  rmSync(p.screenSpool, { force: true });
  rmSync(p.pendingScreenBatch, { force: true });
}

export function purgeSatelliteAuthAndSpool(root = SATELLITE_ROOT): void {
  const p = satellitePaths(root);
  rmSync(p.token, { force: true });
  rmSync(p.screenSpool, { force: true });
  rmSync(p.pendingScreenBatch, { force: true });
  rmSync(p.seq, { force: true });
  purgePrimarySentinelDescriptions(p.photoDescriptions);
}

/** Explicit person-chosen unpair on this Mac: removes config.json and photo sync state along with credentials and spool. */
export function unpairSatelliteLocal(root = SATELLITE_ROOT): void {
  purgeSatelliteAuthAndSpool(root);
  const p = satellitePaths(root);
  rmSync(p.config, { force: true });
  rmSync(p.files, { force: true });
  rmSync(p.photoSyncDb, { force: true });
  rmSync(`${p.photoSyncDb}-wal`, { force: true });
  rmSync(`${p.photoSyncDb}-shm`, { force: true });
}

export function readPendingScreenBatch(
  root = SATELLITE_ROOT
): PendingScreenBatch | undefined {
  const raw = readJson<unknown>(satellitePaths(root).pendingScreenBatch);
  if (raw === undefined) {
    return undefined;
  }
  const parsed = PendingScreenBatchSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function writePendingScreenBatch(
  batch: PendingScreenBatch,
  root = SATELLITE_ROOT
): void {
  const p = satellitePaths(root);
  mkdirSync(p.root, { mode: 0o700, recursive: true });
  writeJson(p.pendingScreenBatch, PendingScreenBatchSchema.parse(batch));
}

export function clearPendingScreenBatch(root = SATELLITE_ROOT): void {
  rmSync(satellitePaths(root).pendingScreenBatch, { force: true });
}

export function readScreenSpool(
  root = SATELLITE_ROOT,
  origin?: string
): SpooledScreenItem[] {
  const p = satellitePaths(root).screenSpool;
  if (!existsSync(p)) {
    return [];
  }
  const out: SpooledScreenItem[] = [];
  for (const line of readFileSync(p, "utf8").split("\n")) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = SpooledScreenItemSchema.safeParse(JSON.parse(line));
      if (parsed.success) {
        if (origin !== undefined && parsed.data.origin !== origin) {
          continue;
        }
        out.push(parsed.data);
      }
    } catch {
      // Skip malformed line rather than stalling flush.
    }
  }
  return out;
}

export function writeScreenSpool(
  items: readonly SpooledScreenItem[],
  root = SATELLITE_ROOT,
  opts: {
    beforeRename?: () => void;
    expectedOrigin?: string;
    writeFile?: typeof writeFileSync;
  } = {}
): void {
  const p = satellitePaths(root);
  mkdirSync(p.root, { mode: 0o700, recursive: true });
  const writeFile = opts.writeFile ?? writeFileSync;
  // Enforce item count and byte bounds by dropping oldest entries first.
  const lines = items.slice(-MAX_SPOOL_ITEMS).map((i) => JSON.stringify(i));
  let totalBytes = lines.reduce((sum, l) => sum + Buffer.byteLength(l) + 1, 0);
  while (lines.length > 1 && totalBytes > MAX_SPOOL_BYTES) {
    const dropped = lines.shift() ?? "";
    totalBytes -= Buffer.byteLength(dropped) + 1;
  }
  const body = lines.length > 0 ? `${lines.join("\n")}\n` : "";
  const tmp = `${p.screenSpool}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFile(tmp, body, { mode: 0o600 });
    opts.beforeRename?.();
    if (
      opts.expectedOrigin !== undefined &&
      readSatelliteConfig(root)?.origin !== opts.expectedOrigin
    ) {
      rmSync(tmp, { force: true });
      return;
    }
    renameSync(tmp, p.screenSpool);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export function appendScreenSpool(
  item: SpooledScreenItem,
  root = SATELLITE_ROOT
): void {
  const origin = item.origin ?? readSatelliteConfig(root)?.origin;
  const tagged: SpooledScreenItem =
    origin !== undefined ? { ...item, origin } : item;
  const existing = readScreenSpool(root, origin);
  existing.push(tagged);
  writeScreenSpool(existing, root, {
    ...(origin !== undefined ? { expectedOrigin: origin } : {}),
  });
}

export function dropScreenSpoolPrefix(
  count: number,
  root = SATELLITE_ROOT,
  expectedOrigin?: string
): void {
  const remaining = readScreenSpool(root, expectedOrigin).slice(count);
  writeScreenSpool(remaining, root, {
    ...(expectedOrigin !== undefined ? { expectedOrigin } : {}),
  });
}

export function readNextScreenSeq(root = SATELLITE_ROOT): number {
  const raw = readJson<{ nextSeq?: number }>(satellitePaths(root).seq);
  return typeof raw?.nextSeq === "number" &&
    Number.isInteger(raw.nextSeq) &&
    raw.nextSeq >= 1
    ? raw.nextSeq
    : 1;
}

export function advanceScreenSeq(
  committedSeq: number,
  root = SATELLITE_ROOT
): void {
  const p = satellitePaths(root);
  mkdirSync(p.root, { mode: 0o700, recursive: true });
  const nextSeq = Math.max(readNextScreenSeq(root), committedSeq + 1);
  writeJson(p.seq, { nextSeq });
}

const PHOTO_SYNC_SCHEMA = `
  create table if not exists synced_photos (
    uuid text primary key,
    content_hash text not null,
    at text not null
  ) without rowid;
`;

export function readSyncedPhotoHashes(
  root = SATELLITE_ROOT
): Map<string, { at: string; contentHash: string }> {
  const p = satellitePaths(root).photoSyncDb;
  if (!existsSync(p)) {
    return new Map();
  }
  const db = openReadOnly(p);
  try {
    const rows = db
      .query<{ at: string; content_hash: string; uuid: string }, []>(
        "select uuid, content_hash, at from synced_photos"
      )
      .all();
    return new Map(
      rows.map((r) => [r.uuid, { at: r.at, contentHash: r.content_hash }])
    );
  } finally {
    db.close();
  }
}

/**
 * Marks every affected photo UUID (new/existing upserts AND removals) as `"__pending__"` before upload so a lost
 * HTTP response can never leave a stale acknowledged hash:
 * - New photo + lost ack + deleted/hidden -> next pass sees `"__pending__"` outside `seen` and emits a removal.
 * - Existing photo + edited/hidden + lost ack + reverted/unhidden -> next pass sees `"__pending__" !== hash` and re-uploads.
 */
export function markPendingPhotoBatch(
  upserts: readonly { at: string; uuid: string }[],
  removals: readonly string[],
  root = SATELLITE_ROOT
): void {
  if (upserts.length === 0 && removals.length === 0) {
    return;
  }
  const p = satellitePaths(root);
  mkdirSync(p.root, { mode: 0o700, recursive: true });
  const db = openWritable(p.photoSyncDb);
  try {
    db.run(PHOTO_SYNC_SCHEMA);
    const ins = db.query(
      "insert into synced_photos (uuid, content_hash, at) values (?, '__pending__', ?) on conflict(uuid) do update set content_hash = '__pending__', at = excluded.at"
    );
    const markRem = db.query(
      "update synced_photos set content_hash = '__pending__' where uuid = ?"
    );
    db.transaction(() => {
      for (const u of upserts) {
        ins.run(u.uuid, u.at);
      }
      for (const uuid of removals) {
        markRem.run(uuid);
      }
    })();
  } finally {
    db.close();
  }
}

export function commitPhotoSyncBatch(
  upserts: readonly { at: string; contentHash: string; uuid: string }[],
  removals: readonly string[],
  root = SATELLITE_ROOT
): void {
  const p = satellitePaths(root);
  mkdirSync(p.root, { mode: 0o700, recursive: true });
  const db = openWritable(p.photoSyncDb, 30_000);
  try {
    db.run(PHOTO_SYNC_SCHEMA);
    const put = db.query(
      `insert into synced_photos (uuid, content_hash, at) values (?, ?, ?)
       on conflict (uuid) do update set content_hash = excluded.content_hash, at = excluded.at`
    );
    const del = db.query("delete from synced_photos where uuid = ?");
    db.transaction(() => {
      for (const u of upserts) {
        put.run(u.uuid, u.contentHash, u.at);
      }
      for (const uuid of removals) {
        del.run(uuid);
      }
    })();
  } finally {
    db.close();
  }
}

export type TokenCheckResult =
  | { accessToken: string; state: "ok" }
  | { state: "missing" | "reauth_required" | "revoked" | "transient" };

/**
 * Ensures a valid access token before any satellite upload.
 * - Refreshes proactively when `now >= expiresAt - 60s` or when `forceRefresh` is true (after a 401).
 * - Distinguishes confirmed `client_revoked` (purges tokens + spool) from `reauth_required` (lost/pruned refresh
 *   grant on a still-paired client: preserves spool) and transient network/5xx failures (preserves spool).
 */
export type SatelliteFetch = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export async function ensureValidAccessToken({
  fetchFn = fetch,
  forceRefresh = false,
  now = clock,
  root = SATELLITE_ROOT,
}: {
  fetchFn?: SatelliteFetch;
  forceRefresh?: boolean;
  now?: () => Date;
  root?: string;
} = {}): Promise<TokenCheckResult> {
  const cfg = readSatelliteConfig(root);
  const tok = readSatelliteToken(root);
  if (!(cfg && tok)) {
    return { state: "missing" };
  }
  if (tok.origin !== undefined && tok.origin !== cfg.origin) {
    // Reject cross-host credential mismatch before any cached-token use or refresh request.
    return { state: "missing" };
  }
  if (tok.status === "reauth_required") {
    return { state: "reauth_required" };
  }
  const nowMs = now().getTime();
  if (!forceRefresh && nowMs < tok.expiresAt - REFRESH_SKEW_MS) {
    return { accessToken: tok.accessToken, state: "ok" };
  }
  // One refresh at a time per token: the host takes a refresh token twice at most, and the collectors and each command's
  // result ask side by side.
  const key = `${root}\n${tok.refreshToken}`;
  const refreshing =
    refreshes.get(key) ??
    refreshAccessToken({ cfg, fetchFn, nowMs, root, tok }).finally(() => {
      refreshes.delete(key);
    });
  refreshes.set(key, refreshing);
  return await refreshing;
}

const refreshes = new Map<string, Promise<TokenCheckResult>>();

async function refreshAccessToken({
  cfg,
  fetchFn,
  nowMs,
  root,
  tok,
}: {
  cfg: SatelliteConfig;
  fetchFn: SatelliteFetch;
  nowMs: number;
  root: string;
  tok: SatelliteToken;
}): Promise<TokenCheckResult> {
  const body = new URLSearchParams({
    client_id: tok.clientId,
    grant_type: "refresh_token",
    refresh_token: tok.refreshToken,
  });
  let res: Response;
  try {
    res = await fetchFn(`${cfg.origin.replace(/\/$/, "")}/auth/oauth2/token`, {
      body,
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { state: "transient" };
  }
  if (res.status >= 500 || res.status === 429) {
    return { state: "transient" };
  }
  const parsedJson = RefreshTokenReply.safeParse(
    await res.json().catch(() => null)
  );
  const json = parsedJson.success ? parsedJson.data : null;
  // Revalidate that pairing still exists and belongs to the same origin + client before mutating local token state.
  const latestCfg = readSatelliteConfig(root);
  const latestTok = readSatelliteToken(root);
  if (
    !latestCfg ||
    !latestTok ||
    latestCfg.origin !== cfg.origin ||
    latestTok.clientId !== tok.clientId ||
    (latestTok.origin !== undefined && latestTok.origin !== cfg.origin)
  ) {
    return { state: "missing" };
  }
  if (!res.ok) {
    if (
      json?.error === "invalid_grant" &&
      json.error_description === "client_revoked"
    ) {
      purgeSatelliteAuthAndSpool(root);
      return { state: "revoked" };
    }
    if (json?.error === "invalid_grant" || json?.error === "invalid_client") {
      writeSatelliteToken({ ...latestTok, status: "reauth_required" }, root);
      return { state: "reauth_required" };
    }
    return { state: "transient" };
  }
  if (
    typeof json?.access_token !== "string" ||
    typeof json.refresh_token !== "string" ||
    typeof json.expires_in !== "number"
  ) {
    return { state: "transient" };
  }
  const updated: SatelliteToken = {
    accessToken: json.access_token,
    clientId: tok.clientId,
    expiresAt: nowMs + json.expires_in * 1000,
    origin: tok.origin ?? cfg.origin,
    refreshToken: json.refresh_token,
    status: "ok",
  };
  writeSatelliteToken(updated, root);
  return { accessToken: updated.accessToken, state: "ok" };
}
