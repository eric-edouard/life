import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { HOME } from "../../core/platform";

/**
 * Where a file is written for Messages or Mail to read: a folder of the user's own that the app can open (a sandboxed
 * app can't read Life's state folder). A fresh folder for each send, removed after it. ponytail: ~/Pictures, a folder
 * macOS asks nothing for; if one ever refuses it, the send reads `not sent` and this is the knob.
 */
export const APP_FILES_FOLDER = join(HOME, "Pictures", "Life sends");

/** A slow line's upload, in bytes a second (2 Mbit/s): slower than this, a file that arrives late reads `may have gone`. */
const SLOW_UPLINK = 250_000;

/** How long a file of `size` bytes is waited for: `ms`, what any file gets, then its upload on a slow line. A send's waits and its `limitMs` both read it, so they agree. */
export const fileWaitMs = (ms: number, size: number) =>
  ms + Math.ceil((size / SLOW_UPLINK) * 1000);

/** Clones `files` with `COPYFILE_FICLONE` into isolated per-index folders under `root`, runs `run`, and cleans up. */
export async function withStagedFiles<T>(
  files: readonly { name: string; path: string }[],
  {
    onStageError,
    prefix,
    root,
    sanitizeName,
  }: {
    onStageError?: (error: unknown) => never;
    prefix: string;
    root: string;
    sanitizeName?: (name: string) => string;
  },
  run: (paths: string[]) => Promise<T>
): Promise<T> {
  if (files.length === 0) return await run([]);
  let folder: string | undefined;
  try {
    const paths: string[] = [];
    try {
      await mkdir(root, { recursive: true });
      folder = await mkdtemp(join(root, prefix));
      for (const [i, file] of files.entries()) {
        const raw = basename(file.name);
        const path = join(folder, String(i), sanitizeName?.(raw) ?? raw);
        await mkdir(dirname(path), { recursive: true });
        await copyFile(file.path, path, constants.COPYFILE_FICLONE);
        paths.push(path);
      }
    } catch (error) {
      if (onStageError) onStageError(error);
      throw error;
    }
    return await run(paths);
  } finally {
    if (folder !== undefined)
      await rm(folder, { force: true, recursive: true });
  }
}
