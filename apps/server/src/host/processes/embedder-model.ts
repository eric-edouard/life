import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

import { MIN } from "../../core/clock";
import { EMBEDDER_FILE } from "../../core/embedder";
import { sha256Of } from "../../core/hash";
import { held, releasePath, takeOwned } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MACHINE_DIR } from "../../core/platform";
import { settings } from "../../core/settings";
import type { EmbedderModelSpec } from "./embedder-download";
import {
  attemptDownloadOnce,
  defaultFreeDiskBytes,
  DownloadAbortError,
} from "./embedder-download";

export type { EmbedderModelSpec } from "./embedder-download";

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
  try {
    rmSync(embedderPartPath(modelsDir, file), { force: true });
  } catch {
    // On Windows an active downloader still holds the `.part` handle; the cancel marker makes it stop and unlink after closing.
  }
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

const terminalFailureOf = (
  error: unknown
): EmbedderDownloadOutcome | undefined => {
  if (
    error instanceof DownloadAbortError &&
    (error.code === "disallowed_redirect" ||
      error.code === "disk_full" ||
      error.code === "size_exceeded")
  ) {
    return { detail: error.message, reason: error.code, state: "failed" };
  }
  return undefined;
};

const finalAttemptFailureOf = (error: unknown): EmbedderDownloadOutcome => {
  if (error instanceof DownloadAbortError && error.code !== "cancelled") {
    return { detail: error.message, reason: error.code, state: "failed" };
  }
  return {
    detail: error instanceof Error ? error.message : String(error),
    reason: "network_error",
    state: "failed",
  };
};

async function downloadPartWithRetries(opts: {
  file: EmbedderModelSpec;
  isCancelledNow: () => boolean;
  modelsDir: string;
  options: EmbedderDownloadOptions;
  partPath: string;
  signal: AbortSignal;
}): Promise<EmbedderDownloadOutcome | null> {
  const maxAttempts = opts.options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryBaseMs = opts.options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (opts.isCancelledNow()) {
      await rm(opts.partPath, { force: true });
      return { state: "cancelled" };
    }
    try {
      await attemptDownloadOnce(
        opts.partPath,
        opts.modelsDir,
        opts.file,
        opts.signal,
        opts.isCancelledNow,
        {
          allowedHosts: opts.options.allowedHosts,
          allowLoopbackHttp: opts.options.allowLoopbackHttp,
          diskHeadroomBytes:
            opts.options.diskHeadroomBytes ?? DEFAULT_HEADROOM_BYTES,
          fetchImpl: opts.options.fetchImpl ?? fetch,
          freeDiskBytes: opts.options.freeDiskBytes ?? defaultFreeDiskBytes,
          onProgress: opts.options.onProgress,
          stallTimeoutMs:
            opts.options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS,
        }
      );
      return null;
    } catch (error) {
      if (
        opts.isCancelledNow() ||
        (error instanceof DownloadAbortError && error.code === "cancelled")
      ) {
        await rm(opts.partPath, { force: true });
        return { state: "cancelled" };
      }
      const terminal = terminalFailureOf(error);
      if (terminal !== undefined) {
        return terminal;
      }
      if (attempt === maxAttempts) {
        return finalAttemptFailureOf(error);
      }
      await Bun.sleep(retryBaseMs * 2 ** (attempt - 1));
    }
  }
  return null;
}

async function finalizeDownloadedPart(opts: {
  file: EmbedderModelSpec;
  finalPath: string;
  isCancelledNow: () => boolean;
  onReady?: (path: string) => Promise<void> | void;
  partPath: string;
  stampPath: string;
}): Promise<EmbedderDownloadOutcome> {
  if (opts.isCancelledNow()) {
    await rm(opts.partPath, { force: true });
    return { state: "cancelled" };
  }
  const partInfo = lstatSync(opts.partPath);
  if (!partInfo.isFile() || partInfo.size !== opts.file.bytes) {
    await rm(opts.partPath, { force: true });
    return {
      detail: `downloaded file size ${partInfo.size} !== ${opts.file.bytes}`,
      reason: "size_exceeded",
      state: "failed",
    };
  }
  const digest = await sha256Of(opts.partPath);
  if (opts.isCancelledNow()) {
    await rm(opts.partPath, { force: true });
    return { state: "cancelled" };
  }
  if (digest !== opts.file.sha256) {
    await rm(opts.partPath, { force: true });
    return {
      detail: `sha256 mismatch: expected ${opts.file.sha256}, got ${digest}`,
      reason: "hash_mismatch",
      state: "failed",
    };
  }
  await rename(opts.partPath, opts.finalPath);
  writeStamp(opts.finalPath, opts.stampPath, opts.file.sha256);
  if (opts.onReady !== undefined) {
    await opts.onReady(opts.finalPath);
  }
  return { path: opts.finalPath, state: "ready" };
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
    const isCancelledNow = () =>
      controller.signal.aborted || isEmbedderModelDisabled(modelsDir, file);

    try {
      const early = await downloadPartWithRetries({
        file,
        isCancelledNow,
        modelsDir,
        options,
        partPath,
        signal: controller.signal,
      });
      if (early !== null) {
        return early;
      }
      return await finalizeDownloadedPart({
        file,
        finalPath,
        isCancelledNow,
        onReady: options.onReady,
        partPath,
        stampPath,
      });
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
