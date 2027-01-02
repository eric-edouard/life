import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
} from "node:fs";

import { BoundedCache } from "./cached";
import type { FileStamp } from "./file-stamp";
import { isSameFile, isSameNode, seenOf } from "./file-stamp";
import { errorCodeOf } from "./thrown-error";

/**
 * A file's complete lines (none when it is missing): a line still being appended, with no newline yet, waits for the
 * next read. Synchronous, so the source readers can show what memory/files.jsonl says of their files.
 */
export function linesOf(path: string) {
  const all = (existsSync(path) ? readFileSync(path, "utf8") : "").split("\n");
  all.pop();
  return all;
}

/** The file at `path` opened to read, or undefined when there is none. */
export function openIfThere(path: string, flags = "r") {
  try {
    return openSync(path, flags);
  } catch (e) {
    if (errorCodeOf(e) === "ENOENT") {
      return undefined;
    }
    throw e;
  }
}

/** Bytes `from` to `to` of the open file `fd`; a file that ends before `to` (cut since its stat) throws, keeping the last read. */
export function readBytes(fd: number, from: number, to: number) {
  const bytes = Buffer.alloc(Math.max(0, to - from));
  let n = 0;
  while (n < bytes.length) {
    const got = readSync(fd, bytes, n, bytes.length - n, from + n);
    if (got === 0) {
      throw new Error(`file ended at byte ${from + n}, before ${to}`);
    }
    n += got;
  }
  return bytes;
}

/** How many bytes a scan reads at once (more only for a longer line). */
const SCAN = 64 * 1024;

/** Scans complete lines in chunks, reporting byte offsets; the returned offset excludes a torn tail. */
export function readLinesAt(
  fd: number,
  from: number,
  size: number,
  line: (at: number, bytes: Buffer) => void
) {
  let pos = from;
  let want = SCAN;
  while (pos < size) {
    const bytes = readBytes(fd, pos, Math.min(size, pos + want));
    const last = bytes.lastIndexOf(10);
    if (last === -1) {
      if (pos + bytes.length >= size) {
        break;
      }
      want *= 2;
      continue;
    }
    for (let i = 0, j = bytes.indexOf(10); j >= 0 && j <= last;) {
      line(pos + i, bytes.subarray(i, j));
      i = j + 1;
      j = bytes.indexOf(10, i);
    }
    pos += last + 1;
    want = SCAN;
  }
  return pos;
}

/** Every `LINE_STEP`-th line's byte is kept: a read from any line reads its block of at most that many lines. */
const LINE_STEP = 1024;
interface LineIndex extends FileStamp {
  count: number;
  end: number;
  /** `starts[k]`: the byte line `k * LINE_STEP` starts at. */
  starts: number[];
}
const lineIndexes = new BoundedCache<string, LineIndex>(64);
/** Where the open file's complete lines start (`LineIndex`), read once per process, then only its new bytes (in place). */
function readLineIndex(path: string, fd: number) {
  const s = fstatSync(fd);
  const last = lineIndexes.get(path);
  if (last && isSameFile(last, s)) {
    return last;
  }
  // Whole rewrites use writeWhole; same-inode growth keeps its sparse checkpoints.
  const before =
    last && isSameNode(last, s) && s.size >= last.end ? last : undefined;
  const addedStarts: number[] = [];
  let count = before?.count ?? 0;
  const end = readLinesAt(fd, before?.end ?? 0, s.size, (at) => {
    if (count % LINE_STEP === 0) {
      addedStarts.push(at);
    }
    count += 1;
  });
  const starts = before?.starts ?? [];
  for (const start of addedStarts) {
    starts.push(start);
  }
  const next = { ...seenOf(s), count, end, starts };
  lineIndexes.set(path, next);
  return next;
}

/** A file's complete lines, blanks included (`linesOf`'s count). */
export function readLineCount(path: string) {
  const fd = openIfThere(path);
  if (fd === undefined) {
    lineIndexes.delete(path);
    return 0;
  }
  try {
    return readLineIndex(path, fd).count;
  } finally {
    closeSync(fd);
  }
}

/** Streams [from,to) through one descriptor and one sparse-index block at a time; breaking closes the descriptor. */
export function* readLines(
  path: string,
  from: number,
  to = Number.POSITIVE_INFINITY
) {
  const fd = openIfThere(path);
  if (fd === undefined) {
    lineIndexes.delete(path);
    return;
  }
  try {
    const ix = readLineIndex(path, fd);
    const { end } = ix;
    const stop = Math.min(to, ix.count);
    if (from >= stop) {
      return;
    }
    for (let k = Math.floor(from / LINE_STEP); k * LINE_STEP < stop; k += 1) {
      const block = readBytes(fd, ix.starts[k] ?? 0, ix.starts[k + 1] ?? end)
        .toString("utf8")
        .split("\n");
      const first = k * LINE_STEP;
      for (
        let n = Math.max(from, first);
        n < Math.min(stop, first + LINE_STEP);
        n += 1
      ) {
        yield block[n - first] ?? "";
      }
    }
  } finally {
    closeSync(fd);
  }
}

/** Streams complete lines backwards in byte chunks, preserving split UTF-8; breaking closes the descriptor. */
// withTail also yields the unended last line, for readers that validate it themselves.
export function* readLinesReverse(
  path: string,
  chunkSize = SCAN,
  { withTail = false } = {}
) {
  const fd = openIfThere(path);
  if (fd === undefined) {
    return;
  }
  try {
    const { size } = fstatSync(fd);
    const end = withTail
      ? size + (size > 0 && readBytes(fd, size - 1, size)[0] !== 10 ? 1 : 0)
      : lastNewlineEnd(fd, size);
    if (end === 0) {
      return;
    }
    let pos = end - 1;
    let carry: Buffer = Buffer.alloc(0);
    while (pos > 0) {
      const start = Math.max(0, pos - chunkSize);
      const chunk = readBytes(fd, start, pos);
      const combined = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk;
      let tail = combined.length;
      while (tail > 0) {
        const nl = combined.lastIndexOf(10, tail - 1);
        if (nl === -1) {
          break;
        }
        yield combined.subarray(nl + 1, tail).toString("utf8");
        tail = nl;
      }
      carry =
        tail > 0 ? Buffer.from(combined.subarray(0, tail)) : Buffer.alloc(0);
      pos = start;
    }
    yield carry.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Byte offset just past the last `\n` in `fd` (0 when none), scanning backwards in `SCAN`-byte chunks. */
export function lastNewlineEnd(fd: number, size: number) {
  let pos = size;
  while (pos > 0) {
    const start = Math.max(0, pos - SCAN);
    const chunk = readBytes(fd, start, pos);
    const nl = chunk.lastIndexOf(10);
    if (nl !== -1) {
      return start + nl + 1;
    }
    pos = start;
  }
  return 0;
}

/** Forgets a repaired file's sparse line checkpoints. */
export const forgetLines = (path: string) => lineIndexes.delete(path);

/** A raw session-line page; no cursor starts at the newest limit lines, a cursor names its first line. */
export interface LinePage {
  cursor?: number;
  limit: number;
}

/** A bounded line page; the shared sparse index advances only on appended bytes. */
export const readLinePage = (file: string, page?: LinePage): string[] => {
  if (!page) {
    return linesOf(file);
  }
  const from = page.cursor ?? Math.max(0, readLineCount(file) - page.limit);
  return [...readLines(file, from, from + page.limit)];
};
