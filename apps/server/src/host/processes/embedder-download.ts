import { createWriteStream, existsSync, statSync } from "node:fs";
import { rm, statfs } from "node:fs/promises";

import { isAllowedEmbedderUrl } from "../../core/embedder";

export interface EmbedderModelSpec {
  bytes: number;
  sha256: string;
  url: string;
}

const MAX_REDIRECT_HOPS = 5;
const CANCEL_POLL_MS = 250;
const RM_PART_OPTS = { force: true, maxRetries: 5, retryDelay: 100 } as const;

const destroyWriter = (
  writer: ReturnType<typeof createWriteStream>
): Promise<void> =>
  new Promise((resolve) => {
    if (writer.closed) {
      resolve();
      return;
    }
    writer.once("error", () => undefined);
    writer.once("close", () => resolve());
    writer.destroy();
  });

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

export class DownloadAbortError extends Error {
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

export async function defaultFreeDiskBytes(dir: string): Promise<number> {
  const fsStats = await statfs(dir);
  return fsStats.bavail * fsStats.bsize;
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
    await destroyWriter(writer);
    if (isEnospc(error)) {
      await rm(partPath, RM_PART_OPTS);
      throw new DownloadAbortError("disk_full", "ENOSPC while writing model");
    }
    if (isStreamCancelled()) {
      await rm(partPath, RM_PART_OPTS);
      throw new DownloadAbortError("cancelled", "download cancelled");
    }
    if (error instanceof DownloadAbortError) {
      if (error.code === "size_exceeded" || error.code === "cancelled") {
        await rm(partPath, RM_PART_OPTS);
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

export async function attemptDownloadOnce(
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
    return await attemptDownloadOnce(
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
