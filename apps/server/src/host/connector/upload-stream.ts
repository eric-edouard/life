import type { FileHandle } from "node:fs/promises";

import { sha256Hasher } from "../../core/hash";

/** How long an upload may send nothing before it is given up: it may last as long as its bytes keep coming. */
export const UPLOAD_IDLE_MS = 60_000;

/** Whether a write failed because the disk, or his share of it, is full. */
export const isDiskFull = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOSPC" || error.code === "EDQUOT");

/** Why an upload was not kept: only these, never its size. */
export type UploadRefusal = "cut" | "disk full" | "empty" | "stalled";

/** Writes `body` to `file` as it comes, hashing it; its reader is let go however it ends. */
export async function writeUpload(
  body: ReadableStream<Uint8Array>,
  file: FileHandle,
  idleMs = UPLOAD_IDLE_MS
): Promise<{ hex: string; size: number } | { refused: UploadRefusal }> {
  const hasher = sha256Hasher();
  const reader = body.getReader();
  // Never waited on (a stalled sender would hold it), and nothing to do if it fails.
  const letGo = () => Promise.allSettled([reader.cancel()]);
  const sender = { isStalled: false };
  // It ends the read under way. Never a race against one lasting promise: that would hold every chunk read.
  const timer = setTimeout(() => {
    sender.isStalled = true;
    void letGo();
  }, idleMs);
  let size = 0;
  try {
    for (;;) {
      timer.refresh();
      // It fails when the sender goes away mid-body.
      const read = await reader.read().catch(() => "cut" as const);
      if (sender.isStalled) {
        return { refused: "stalled" };
      }
      if (read === "cut") {
        return { refused: read };
      }
      if (read.done) {
        return { hex: hasher.digest("hex"), size };
      }
      hasher.update(read.value);
      for (let at = 0; at < read.value.byteLength;) {
        at += (await file.write(read.value, at)).bytesWritten;
      }
      size += read.value.byteLength;
    }
  } finally {
    clearTimeout(timer);
    void letGo();
  }
}
