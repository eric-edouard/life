import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** A file as a read saw it: unchanged while its inode, birth time, size and mtime are. */
export interface FileStamp {
  birthtimeMs: number;
  ino: number;
  mtimeMs: number;
  size: number;
}
/** The same file, maybe grown: the same inode and birth time (an inode number reused for a new file is born later). */
export const isSameNode = (a: FileStamp, s: FileStamp) =>
  a.ino === s.ino && a.birthtimeMs === s.birthtimeMs;
// An unchanged inode, size and mtime is trusted: a same-size rewrite within one mtime tick (APFS: nanoseconds) would
// be missed; only code that appends or rewrites whole writes these files.
export const isSameFile = (a: FileStamp, s: FileStamp) =>
  isSameNode(a, s) && a.size === s.size && a.mtimeMs === s.mtimeMs;
export const seenOf = (s: FileStamp): FileStamp => ({
  birthtimeMs: s.birthtimeMs,
  ino: s.ino,
  mtimeMs: s.mtimeMs,
  size: s.size,
});

/** A file as a stat sees it; undefined when it is absent or unreadable. Stats only. */
export function readFileStamp(path: string): FileStamp | undefined {
  try {
    const s = statSync(path, { throwIfNoEntry: false });
    return s && seenOf(s);
  } catch {
    return undefined;
  }
}
/** Two stamps of one file are of it unchanged (`isSameFile`), or both absent. */
export const isSameStamp = (
  a: FileStamp | undefined,
  b: FileStamp | undefined
) => (a && b ? isSameFile(a, b) : a === b);

/** What last changed under `paths` (files or folders, walked; a missing one counts nothing): the newest mtime and the bytes in all. Stats only, no read. */
export function readChangeStamp(paths: readonly string[]) {
  let newest = 0;
  let bytes = 0;
  const visit = (path: string) => {
    const s = statSync(path, { throwIfNoEntry: false });
    if (s?.isDirectory() === true) {
      for (const name of readdirSync(path)) {
        visit(join(path, name));
      }
    } else if (s) {
      newest = Math.max(newest, s.mtimeMs);
      bytes += s.size;
    }
  };
  for (const path of paths) {
    visit(path);
  }
  return `${newest}/${bytes}`;
}
