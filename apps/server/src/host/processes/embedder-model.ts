import {
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rename, rm, statfs } from "node:fs/promises";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import { EMBEDDER_FILE, isAllowedEmbedderUrl } from "../../core/embedder";
import { sha256Of } from "../../core/hash";
import { held, releasePath, takeOwned } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MACHINE_DIR } from "../../core/platform";
import { settings } from "../../core/settings";

// On-demand download manager for the local semantic search model (EmbeddingGemma-300M GGUF, ~318 MiB).
// Keeps the Mac DMG lean while preserving offline keyword search during setup and first use:
// - Single-owner per destination (cross-process lockfile + in-process single-flight).
// - Triggered only after setup finishes (never blocks onboarding, pairing, or Ask Life).
// - Strict privacy boundary: `credentials: "omit"`, manual redirect resolution against an exact HTTPS host allowlist,
//   bounded hop count, and zero personal data sent.
// - Integrity & resilience: disk-space pre-check + ENOSPC `.part` cleanup, validated HTTP 206 `Content-Range` resume,
//   200 full restart, 416 `.part` reset + single retry, exact byte ceiling while streaming before hashing, bounded
//   exponential retries, full-file SHA-256 verification before atomic rename, cached-file integrity verification, and
//   persistent cancellation honored across supervisor ticks until explicit retry.

export interface EmbedderModelSpec {
  bytes: number;
  sha256: string;
  url: string;
}

export type EmbedderModelState =
  | "disabled"
  | "downloading"
  | "pending"
  | "ready";

export interface EmbedderModelStatus {
  downloadedBytes: number;
  state: EmbedderModelState;
  totalBytes: number;
}

const EMBEDDER_DOWNLOAD: EmbedderModelSpec = {
  ...EMBEDDER_FILE,
  bytes: 333_590_944,
};

export type EmbedderDownloadOutcome =
  | { path: string; state: "ready" }
  | { state: "already_ready"; path: string }
  | { state: "busy" }
  | { state: "cancelled" }
  | { state: "disabled" }
  | {
      reason:
        | "disallowed_redirect"
        | "disk_full"
        | "hash_mismatch"
        | "http_error"
        | "network_error"
        | "size_exceeded"
        | "truncated";
      state: "failed";
      detail?: string;
    };

export interface EmbedderDownloadOptions {
  /** Override allowed hosts (for loopback unit tests only). */
  allowedHosts?: ReadonlySet<string>;
  /** Allow `http://127.0.0.1` when `allowedHosts` includes `127.0.0.1` (for loopback unit tests only). */
  allowLoopbackHttp?: boolean;
  /** Minimum extra free disk space required beyond remaining download bytes (default 100 MiB). */
  diskHeadroomBytes?: number;
  fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
  file?: EmbedderModelSpec;
  /** Override free disk byte reader (for deterministic ENOSPC tests). */
  freeDiskBytes?: (dir: string) => Promise<number>;
  maxAttempts?: number;
  modelsDir?: string;
  onProgress?: (written: number, total: number) => void;
  /** Called once a fresh download passes SHA-256 and atomically lands, to reconcile launchd live. */
  onReady?: (path: string) => Promise<void> | void;
  retryBaseMs?: number;
  signal?: AbortSignal;
  stallTimeoutMs?: number;
}

interface VerifiedStamp {
  mtimeMs: number;
  sha256: string;
  size: number;
}

const DEFAULT_HEADROOM_BYTES = 100 * 1024 * 1024;
const MAX_REDIRECT_HOPS = 5;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 2000;
const DEFAULT_STALL_TIMEOUT_MS = 2 * MIN;

export const defaultModelsDir = () => join(MACHINE_DIR, "models");
export const embedderModelPath = (
  modelsDir = defaultModelsDir(),
  file: EmbedderModelSpec = EMBEDDER_DOWNLOAD
) => join(modelsDir, `${file.sha256}.gguf`);
export const embedderPartPath = (
  modelsDir = defaultModelsDir(),
  file: EmbedderModelSpec = EMBEDDER_DOWNLOAD
) => `${embedderModelPath(modelsDir, file)}.part`;
export const embedderVerifiedStampPath = (
  modelsDir = defaultModelsDir(),
  file: EmbedderModelSpec = EMBEDDER_DOWNLOAD
) => `${embedderModelPath(modelsDir, file)}.verified.json`;
export const embedderCancelMarkerPath = (
  modelsDir = defaultModelsDir(),
  file: EmbedderModelSpec = EMBEDDER_DOWNLOAD
) => `${embedderModelPath(modelsDir, file)}.cancelled`;
const embedderLockPath = (
  modelsDir = defaultModelsDir(),
  file: EmbedderModelSpec = EMBEDDER_DOWNLOAD
) => `${embedderModelPath(modelsDir, file)}.lock`;

const inFlightDownloads = new Map<string, Promise<EmbedderDownloadOutcome>>();
const activeAborts = new Map<string, AbortController>();

/** Whether semantic model downloading is currently disabled via `search.semanticModel` or persistent cancel marker. */
export function isEmbedderModelDisabled(
  modelsDir = defaultModelsDir(),
  file: EmbedderModelSpec = EMBEDDER_DOWNLOAD,
  settingValue = settings().search?.semanticModel
): boolean {
  return (
    settingValue === false ||
    existsSync(embedderCancelMarkerPath(modelsDir, file))
  );
}

/** Persistently cancels any in-flight or future automatic download until `retryEmbedderModelDownload` is called. */
export function cancelEmbedderModelDownload(
  modelsDir = defaultModelsDir(),
  file: EmbedderModelSpec = EMBEDDER_DOWNLOAD
): void {
  const finalPath = embedderModelPath(modelsDir, file);
  mkdirSync(modelsDir, { recursive: true });
  writeFileSync(embedderCancelMarkerPath(modelsDir, file), "cancelled\n");
  activeAborts.get(finalPath)?.abort(new Error("embedder download cancelled"));
  rmSync(embedderPartPath(modelsDir, file), { force: true });
}

/** Clears the persistent cancel marker so future ticks or an explicit retry can download the model. */
export function retryEmbedderModelDownload(
  modelsDir = defaultModelsDir(),
  file: EmbedderModelSpec = EMBEDDER_DOWNLOAD
): void {
  rmSync(embedderCancelMarkerPath(modelsDir, file), { force: true });
}

/**
 * Reads cross-process semantic model download status directly from disk (verified stamp, cancel marker, lockfile, and
 * `.part` size), so any host process answering `/status/embedder` reports accurate live progress without shared memory.
 */
export function readEmbedderModelStatus(
  modelsDir = defaultModelsDir(),
  file: EmbedderModelSpec = EMBEDDER_DOWNLOAD,
  settingValue = settings().search?.semanticModel
): EmbedderModelStatus {
  const modelPath = embedderModelPath(modelsDir, file);
  const stamp = readStamp(embedderVerifiedStampPath(modelsDir, file));
  if (existsSync(modelPath) && stamp !== null) {
    try {
      const stat = lstatSync(modelPath);
      if (
        stat.isFile() &&
        !stat.isSymbolicLink() &&
        stat.size === file.bytes &&
        stamp.sha256 === file.sha256 &&
        stamp.size === stat.size
      ) {
        return {
          downloadedBytes: file.bytes,
          state: "ready",
          totalBytes: file.bytes,
        };
      }
    } catch {
      // Fall through to non-ready state when stat races cleanup.
    }
  }
  if (isEmbedderModelDisabled(modelsDir, file, settingValue)) {
    return {
      downloadedBytes: 0,
      state: "disabled",
      totalBytes: file.bytes,
    };
  }
  let partBytes = 0;
  const partPath = embedderPartPath(modelsDir, file);
  if (existsSync(partPath)) {
    try {
      const stat = lstatSync(partPath);
      if (stat.isFile() && !stat.isSymbolicLink()) {
        partBytes = Math.max(0, Math.min(file.bytes, stat.size));
      }
    } catch {
      partBytes = 0;
    }
  }
  if (held(embedderLockPath(modelsDir, file)) !== null) {
    return {
      downloadedBytes: partBytes,
      state: "downloading",
      totalBytes: file.bytes,
    };
  }
  return {
    downloadedBytes: partBytes,
    state: "pending",
    totalBytes: file.bytes,
  };
}

function readStamp(path: string): VerifiedStamp | null {
  if (!existsSync(path)) {
    return null;
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (
      typeof raw === "object" &&
      raw !== null &&
      "mtimeMs" in raw &&
      "size" in raw &&
      "sha256" in raw &&
      typeof raw.mtimeMs === "number" &&
      typeof raw.size === "number" &&
      typeof raw.sha256 === "string"
    ) {
      return { mtimeMs: raw.mtimeMs, sha256: raw.sha256, size: raw.size };
    }
    return null;
  } catch {
    return null;
  }
}

function writeStamp(
  modelPath: string,
  stampPath: string,
  sha256: string
): void {
  const info = statSync(modelPath);
  const stamp: VerifiedStamp = {
    mtimeMs: info.mtimeMs,
    sha256,
    size: info.size,
  };
  writeFileSync(stampPath, `${JSON.stringify(stamp)}\n`);
}

/**
 * Verifies a cached `.gguf` file on disk (regular file, exact byte size, and SHA-256).
 * When `fastStamp` is true and a matching `.verified.json` stamp matches `(mtimeMs, size, sha256)`, avoids
 * re-hashing 318 MiB on frequent status polls; otherwise hashes the entire file and deletes corrupt copies.
 */
export async function verifyCachedEmbedderModel(
  modelsDir = defaultModelsDir(),
  file: EmbedderModelSpec = EMBEDDER_DOWNLOAD,
  { fastStamp = false }: { fastStamp?: boolean } = {}
): Promise<string | undefined> {
  const modelPath = embedderModelPath(modelsDir, file);
  const stampPath = embedderVerifiedStampPath(modelsDir, file);
  if (!existsSync(modelPath)) {
    return undefined;
  }
  let info: ReturnType<typeof lstatSync>;
  try {
    info = lstatSync(modelPath);
  } catch {
    return undefined;
  }
  if (!info.isFile() || info.size !== file.bytes) {
    await rm(modelPath, { force: true });
    await rm(stampPath, { force: true });
    return undefined;
  }
  if (fastStamp) {
    const stamp = readStamp(stampPath);
    if (
      stamp !== null &&
      stamp.sha256 === file.sha256 &&
      stamp.size === info.size &&
      stamp.mtimeMs === info.mtimeMs
    ) {
      return modelPath;
    }
  }
  const actual = await sha256Of(modelPath);
  if (actual !== file.sha256) {
    await rm(modelPath, { force: true });
    await rm(stampPath, { force: true });
    return undefined;
  }
  writeStamp(modelPath, stampPath, file.sha256);
  return modelPath;
}

/** Resolves the verified model path from `modelsDir` (or app-bundled `resources/embedder/model.gguf` when present and valid). */
export async function readVerifiedEmbedderModelPath(
  options: {
    fastStamp?: boolean;
    file?: EmbedderModelSpec;
    modelsDir?: string;
    resourcesDir?: string;
  } = {}
): Promise<string | undefined> {
  const file = options.file ?? EMBEDDER_DOWNLOAD;
  const modelsDir = options.modelsDir ?? defaultModelsDir();
  const cached = await verifyCachedEmbedderModel(modelsDir, file, {
    fastStamp: options.fastStamp ?? true,
  });
  if (cached !== undefined) {
    return cached;
  }
  if (options.resourcesDir !== undefined && options.resourcesDir !== "") {
    const bundledResourcesModel = join(
      options.resourcesDir,
      "embedder",
      "model.gguf"
    );
    if (existsSync(bundledResourcesModel)) {
      try {
        const info = lstatSync(bundledResourcesModel);
        if (info.isFile() && info.size === file.bytes) {
          return bundledResourcesModel;
        }
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** Parses and validates `Content-Range: bytes <start>-<end>/<total>` for an HTTP 206 resume response. */
export function parseValidContentRange(
  header: string | null,
  expectedStart: number,
  expectedTotal: number
): { end: number; start: number; total: number } | null {
  if (header === null) {
    return null;
  }
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(header.trim());
  if (!match) {
    return null;
  }
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (
    !(
      Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      Number.isSafeInteger(total)
    )
  ) {
    return null;
  }
  if (
    start !== expectedStart ||
    total !== expectedTotal ||
    end < start ||
    end >= total
  ) {
    return null;
  }
  return { end, start, total };
}

class DownloadAbortError extends Error {
  readonly code:
    | "cancelled"
    | "disallowed_redirect"
    | "disk_full"
    | "hash_mismatch"
    | "http_error"
    | "size_exceeded"
    | "truncated";

  constructor(code: DownloadAbortError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const isEnospc = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ENOSPC";

async function defaultFreeDiskBytes(dir: string): Promise<number> {
  const fsStats = await statfs(dir);
  return Number(fsStats.bavail) * Number(fsStats.bsize);
}

/** Follows at most `MAX_REDIRECT_HOPS` redirects manually, validating every hop against `isAllowedEmbedderUrl`. */
async function fetchWithAllowlistedRedirects(
  initialUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  isCancelledNow: () => boolean,
  options: {
    allowedHosts?: ReadonlySet<string>;
    allowLoopbackHttp?: boolean;
    fetchImpl: (input: string | URL, init?: RequestInit) => Promise<Response>;
  }
): Promise<Response> {
  let current = new URL(initialUrl);
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    if (signal.aborted || isCancelledNow()) {
      throw new DownloadAbortError("cancelled", "download cancelled");
    }
    if (
      !isAllowedEmbedderUrl(
        current,
        options.allowedHosts,
        options.allowLoopbackHttp === true
      )
    ) {
      throw new DownloadAbortError(
        "disallowed_redirect",
        `refused embedder download host: ${current.protocol}//${current.host}`
      );
    }
    const res = await options.fetchImpl(current.toString(), {
      credentials: "omit",
      headers,
      redirect: "manual",
      signal,
    });
    if (
      res.status === 301 ||
      res.status === 302 ||
      res.status === 303 ||
      res.status === 307 ||
      res.status === 308
    ) {
      const location = res.headers.get("location");
      if (location === null || location === "") {
        throw new DownloadAbortError(
          "disallowed_redirect",
          `redirect ${res.status} missing location header`
        );
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new DownloadAbortError(
          "disallowed_redirect",
          `exceeded ${MAX_REDIRECT_HOPS} redirect hops`
        );
      }
      current = new URL(location, current);
      continue;
    }
    return res;
  }
  throw new DownloadAbortError(
    "disallowed_redirect",
    `exceeded ${MAX_REDIRECT_HOPS} redirect hops`
  );
}

const CANCEL_POLL_MS = 250;

async function streamToPart(
  res: Response,
  partPath: string,
  startOffset: number,
  expectedTotal: number,
  stallTimeoutMs: number,
  outerSignal: AbortSignal,
  isCancelledNow: () => boolean,
  onProgress?: (written: number, total: number) => void
): Promise<number> {
  if (!res.body) {
    throw new DownloadAbortError("http_error", "empty response body");
  }
  const reader = res.body.getReader();
  const writer = createWriteStream(partPath, {
    flags: startOffset > 0 ? "a" : "w",
  });
  let written = startOffset;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;
  let cancelPoll: ReturnType<typeof setInterval> | undefined;
  const pollState = { cancelled: false };
  const isStreamCancelled = () =>
    outerSignal.aborted || pollState.cancelled || isCancelledNow();
  const resetStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      void reader.cancel(new Error("embedder download stalled"));
    }, stallTimeoutMs);
  };
  const onOuterAbort = () => {
    void reader.cancel(new Error("embedder download cancelled"));
  };
  outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  // Cross-process cancellation: another process (e.g. settings gateway) writes the cancel marker or flips
  // `search.semanticModel: false` on disk, so poll periodically in addition to checking every chunk.
  cancelPoll = setInterval(() => {
    if (isCancelledNow()) {
      pollState.cancelled = true;
      void reader.cancel(new Error("embedder download cancelled"));
    }
  }, CANCEL_POLL_MS);

  const writeChunk = (chunk: Uint8Array): Promise<void> =>
    new Promise((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      writer.once("error", onError);
      const ok = writer.write(chunk, (err) => {
        writer.off("error", onError);
        if (err) {
          reject(err);
        } else if (ok) {
          resolve();
        }
      });
      if (!ok) {
        writer.once("drain", () => {
          writer.off("error", onError);
          resolve();
        });
      }
    });

  const closeWriter = (): Promise<void> =>
    new Promise((resolve, reject) => {
      writer.end((err?: Error | null) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });

  try {
    resetStall();
    for (;;) {
      if (isStreamCancelled()) {
        throw new DownloadAbortError("cancelled", "download cancelled");
      }
      const { done, value } = await reader.read();
      if (isStreamCancelled()) {
        throw new DownloadAbortError("cancelled", "download cancelled");
      }
      if (done) {
        break;
      }
      resetStall();
      written += value.byteLength;
      if (written > expectedTotal) {
        throw new DownloadAbortError(
          "size_exceeded",
          `embedder download exceeded pinned byte limit (${written} > ${expectedTotal})`
        );
      }
      await writeChunk(value);
      onProgress?.(written, expectedTotal);
    }
    await closeWriter();
    return written;
  } catch (error) {
    writer.destroy();
    if (isEnospc(error)) {
      await rm(partPath, { force: true });
      throw new DownloadAbortError("disk_full", "ENOSPC while writing model");
    }
    if (isStreamCancelled()) {
      await rm(partPath, { force: true });
      throw new DownloadAbortError("cancelled", "download cancelled");
    }
    if (error instanceof DownloadAbortError) {
      if (error.code === "size_exceeded" || error.code === "cancelled") {
        await rm(partPath, { force: true });
      }
      throw error;
    }
    throw error;
  } finally {
    clearTimeout(stallTimer);
    clearInterval(cancelPoll);
    outerSignal.removeEventListener("abort", onOuterAbort);
    reader.releaseLock();
  }
}

async function attemptDownloadOnce(
  partPath: string,
  modelsDir: string,
  file: EmbedderModelSpec,
  signal: AbortSignal,
  isCancelledNow: () => boolean,
  options: {
    allowedHosts?: ReadonlySet<string>;
    allowLoopbackHttp?: boolean;
    diskHeadroomBytes: number;
    fetchImpl: (input: string | URL, init?: RequestInit) => Promise<Response>;
    freeDiskBytes: (dir: string) => Promise<number>;
    onProgress?: (written: number, total: number) => void;
    stallTimeoutMs: number;
  },
  allow416Reset = true
): Promise<void> {
  if (signal.aborted || isCancelledNow()) {
    throw new DownloadAbortError("cancelled", "download cancelled");
  }
  let have = existsSync(partPath) ? statSync(partPath).size : 0;
  if (have > file.bytes) {
    await rm(partPath, { force: true });
    have = 0;
  }
  const remaining = Math.max(0, file.bytes - have);
  const available = await options.freeDiskBytes(modelsDir);
  if (available < remaining + options.diskHeadroomBytes) {
    await rm(partPath, { force: true });
    throw new DownloadAbortError(
      "disk_full",
      `insufficient disk space (${available} < ${remaining + options.diskHeadroomBytes})`
    );
  }
  if (have === file.bytes) {
    return;
  }

  const headers: Record<string, string> =
    have > 0 ? { range: `bytes=${have}-` } : {};
  const res = await fetchWithAllowlistedRedirects(
    file.url,
    headers,
    signal,
    isCancelledNow,
    {
      allowedHosts: options.allowedHosts,
      allowLoopbackHttp: options.allowLoopbackHttp,
      fetchImpl: options.fetchImpl,
    }
  );

  if (res.status === 416) {
    await rm(partPath, { force: true });
    if (!allow416Reset) {
      throw new DownloadAbortError(
        "http_error",
        "server returned 416 even after resetting partial download"
      );
    }
    return attemptDownloadOnce(
      partPath,
      modelsDir,
      file,
      signal,
      isCancelledNow,
      options,
      false
    );
  }

  let startOffset = 0;
  if (res.status === 206) {
    if (have === 0) {
      throw new DownloadAbortError(
        "http_error",
        "unexpected 206 Partial Content without Range request"
      );
    }
    const range = parseValidContentRange(
      res.headers.get("content-range"),
      have,
      file.bytes
    );
    if (range === null) {
      await rm(partPath, { force: true });
      throw new DownloadAbortError(
        "http_error",
        `invalid Content-Range header: ${res.headers.get("content-range") ?? "(missing)"}`
      );
    }
    startOffset = have;
  } else if (res.status === 200) {
    const contentLength = res.headers.get("content-length");
    if (contentLength !== null) {
      const parsedLen = Number(contentLength);
      if (Number.isSafeInteger(parsedLen) && parsedLen > file.bytes) {
        await rm(partPath, { force: true });
        throw new DownloadAbortError(
          "size_exceeded",
          `Content-Length ${parsedLen} exceeds pinned size ${file.bytes}`
        );
      }
    }
    startOffset = 0;
  } else {
    throw new DownloadAbortError(
      "http_error",
      `unexpected HTTP status ${res.status}`
    );
  }

  const written = await streamToPart(
    res,
    partPath,
    startOffset,
    file.bytes,
    options.stallTimeoutMs,
    signal,
    isCancelledNow,
    options.onProgress
  );
  if (written < file.bytes) {
    throw new DownloadAbortError(
      "truncated",
      `stream ended early (${written} < ${file.bytes})`
    );
  }
}

/**
 * Ensures the pinned semantic search model is downloaded, SHA-256 verified, and atomically placed into
 * `<modelsDir>/<sha256>.gguf`. Single-owner across processes (`takeOwned`) and in-process (`inFlightDownloads`).
 */
export function ensureEmbedderModel(
  options: EmbedderDownloadOptions = {}
): Promise<EmbedderDownloadOutcome> {
  const file = options.file ?? EMBEDDER_DOWNLOAD;
  const modelsDir = options.modelsDir ?? defaultModelsDir();
  const finalPath = embedderModelPath(modelsDir, file);
  const existing = inFlightDownloads.get(finalPath);
  if (existing !== undefined) {
    return existing;
  }

  const run = (async (): Promise<EmbedderDownloadOutcome> => {
    if (isEmbedderModelDisabled(modelsDir, file)) {
      return existsSync(embedderCancelMarkerPath(modelsDir, file))
        ? { state: "cancelled" }
        : { state: "disabled" };
    }

    const already = await verifyCachedEmbedderModel(modelsDir, file, {
      fastStamp: false,
    });
    if (already !== undefined) {
      return { path: already, state: "already_ready" };
    }

    await mkdir(modelsDir, { recursive: true });
    const lockPath = embedderLockPath(modelsDir, file);
    const lockOwner = takeOwned(lockPath, "embedder-model");
    if (lockOwner === null) {
      return { state: "busy" };
    }

    const controller = new AbortController();
    activeAborts.set(finalPath, controller);
    const onExternalAbort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });
    if (options.signal?.aborted === true) {
      controller.abort(options.signal.reason);
    }

    const partPath = embedderPartPath(modelsDir, file);
    const stampPath = embedderVerifiedStampPath(modelsDir, file);
    const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const retryBaseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    const isCancelledNow = () =>
      controller.signal.aborted || isEmbedderModelDisabled(modelsDir, file);

    try {
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (isCancelledNow()) {
          await rm(partPath, { force: true });
          return { state: "cancelled" };
        }
        try {
          await attemptDownloadOnce(
            partPath,
            modelsDir,
            file,
            controller.signal,
            isCancelledNow,
            {
              allowedHosts: options.allowedHosts,
              allowLoopbackHttp: options.allowLoopbackHttp,
              diskHeadroomBytes:
                options.diskHeadroomBytes ?? DEFAULT_HEADROOM_BYTES,
              fetchImpl: options.fetchImpl ?? fetch,
              freeDiskBytes: options.freeDiskBytes ?? defaultFreeDiskBytes,
              onProgress: options.onProgress,
              stallTimeoutMs:
                options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS,
            }
          );
          break;
        } catch (error) {
          if (
            isCancelledNow() ||
            (error instanceof DownloadAbortError && error.code === "cancelled")
          ) {
            await rm(partPath, { force: true });
            return { state: "cancelled" };
          }
          if (
            error instanceof DownloadAbortError &&
            (error.code === "disallowed_redirect" ||
              error.code === "disk_full" ||
              error.code === "size_exceeded")
          ) {
            return {
              detail: error.message,
              reason: error.code,
              state: "failed",
            };
          }
          if (attempt === maxAttempts) {
            if (
              error instanceof DownloadAbortError &&
              error.code !== "cancelled"
            ) {
              return {
                detail: error.message,
                reason: error.code,
                state: "failed",
              };
            }
            return {
              detail: error instanceof Error ? error.message : String(error),
              reason: "network_error",
              state: "failed",
            };
          }
          const delay = retryBaseMs * 2 ** (attempt - 1);
          await Bun.sleep(delay);
        }
      }

      if (isCancelledNow()) {
        await rm(partPath, { force: true });
        return { state: "cancelled" };
      }

      const partInfo = lstatSync(partPath);
      if (!partInfo.isFile() || partInfo.size !== file.bytes) {
        await rm(partPath, { force: true });
        return {
          detail: `downloaded file size ${partInfo.size} !== ${file.bytes}`,
          reason: "size_exceeded",
          state: "failed",
        };
      }

      const digest = await sha256Of(partPath);
      if (isCancelledNow()) {
        await rm(partPath, { force: true });
        return { state: "cancelled" };
      }
      if (digest !== file.sha256) {
        await rm(partPath, { force: true });
        return {
          detail: `sha256 mismatch: expected ${file.sha256}, got ${digest}`,
          reason: "hash_mismatch",
          state: "failed",
        };
      }

      await rename(partPath, finalPath);
      writeStamp(finalPath, stampPath, file.sha256);
      if (options.onReady !== undefined) {
        await options.onReady(finalPath);
      }
      return { path: finalPath, state: "ready" };
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "embedder.model" });
      return {
        detail: error instanceof Error ? error.message : String(error),
        reason: "network_error",
        state: "failed",
      };
    } finally {
      options.signal?.removeEventListener("abort", onExternalAbort);
      activeAborts.delete(finalPath);
      releasePath(lockPath, lockOwner);
    }
  })().finally(() => {
    inFlightDownloads.delete(finalPath);
  });

  inFlightDownloads.set(finalPath, run);
  return run;
}
