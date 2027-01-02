import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, utimesSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { ASK_FILES_DIR, askFilePathOf } from "../../memory/asks/needs";
import type { UploadRefusal } from "../connector/upload-stream";
import {
  isDiskFull,
  UPLOAD_IDLE_MS,
  writeUpload,
} from "../connector/upload-stream";

/**
 * Keeps an upload's bytes once by their sha256, written as they come and never held whole: their id and size. The same
 * bytes again keep the file and renew its upload time. Refused, or failed in any way, it leaves nothing: `length` is
 * what its sender said it holds.
 */
export async function storeAskFile(
  body: ReadableStream<Uint8Array> | null,
  {
    idleMs = UPLOAD_IDLE_MS,
    length,
  }: { idleMs?: number; length?: number | undefined } = {}
): Promise<{ id: string; size: number } | { refused: UploadRefusal }> {
  if (!body) {
    return { refused: "empty" };
  }
  // Its own part per write: two uploads of the same bytes at once never share one.
  const part = join(ASK_FILES_DIR, `${randomUUID()}.part`);
  try {
    mkdirSync(ASK_FILES_DIR, { mode: 0o700, recursive: true });
    const file = await open(part, "wx", 0o600);
    let written: Awaited<ReturnType<typeof writeUpload>>;
    try {
      written = await writeUpload(body, file, idleMs);
    } finally {
      await file.close();
    }
    if ("refused" in written) {
      return written;
    }
    const { hex, size } = written;
    if (size === 0) {
      return { refused: "empty" };
    }
    if (length !== undefined && size !== length) {
      return { refused: "cut" };
    }
    const id = `file_${hex}`;
    const path = askFilePathOf(id);
    if (existsSync(path)) {
      // Uploaded again: its unclaimed day starts now, and a deletion before now frees it no more.
      const now = clock();
      utimesSync(path, now, now);
    } else {
      renameSync(part, path);
    }
    return { id, size };
  } catch (error) {
    if (isDiskFull(error)) {
      return { refused: "disk full" };
    }
    throw error;
  } finally {
    rmSync(part, { force: true });
  }
}
