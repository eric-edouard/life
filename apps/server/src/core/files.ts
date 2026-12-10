import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { BoundedCache } from "./cached";
import { digest } from "./hash";
import { releasePath, takeOwned } from "./lock";
/**
 * A file's complete lines (none when it is missing): a line still being appended, with no newline yet, waits for the
 * next read. Synchronous, so the source readers can show what memory/files.jsonl says of their files.
 */
export function linesOf(path: string) {
  const all = (existsSync(path) ? readFileSync(path, "utf8") : "").split("\n");
  all.pop();
  return all;
}

/** A file's rows, every line parsed: for files code rewrites (units/, episodes/); an append-only one is `readAppended`. */
export const rowsOf = <T>(path: string, schema: z.ZodType<T>) =>
  linesOf(path)
    .filter(Boolean)
    .map((l) => schema.parse(JSON.parse(l)));

/** A file as a read saw it: unchanged while its inode, birth time, size and mtime are. */
interface Seen {
  birthtimeMs: number;
  ino: number;
  mtimeMs: number;
  size: number;
}
/** The same file, maybe grown: the same inode and birth time (an inode number reused for a new file is born later). */
const isSameNode = (a: Seen, s: Seen) =>
  a.ino === s.ino && a.birthtimeMs === s.birthtimeMs;
// An unchanged inode, size and mtime is trusted: a same-size rewrite within one mtime tick (APFS: nanoseconds) would
// be missed; only code that appends or rewrites whole writes these files.
const isSameFile = (a: Seen, s: Seen) =>
  isSameNode(a, s) && a.size === s.size && a.mtimeMs === s.mtimeMs;
const seenOf = ({ birthtimeMs, ino, mtimeMs, size }: Seen): Seen => ({
  birthtimeMs,
  ino,
  mtimeMs,
  size,
});

/** A file as a stat sees it; undefined when it is absent or unreadable. Stats only. */
export function readFileStamp(path: string): Seen | undefined {
  try {
    const s = statSync(path, { throwIfNoEntry: false });
    return s && seenOf(s);
  } catch {
    return undefined;
  }
}
/** Two stamps of one file are of it unchanged (`isSameFile`), or both absent. */
export const isSameStamp = (a: Seen | undefined, b: Seen | undefined) =>
  a && b ? isSameFile(a, b) : a === b;

/**
 * `read` of a file, kept per process (LRU bounded at `max` entries): read again only once the file changed
 * (`isSameFile`), whole. The value is shared: callers never mutate it.
 */
export function keptReader<T>(read: (path: string) => T, max = 512) {
  const kept = new BoundedCache<string, Seen & { value: T }>(max);
  return (path: string): T => {
    const s = statSync(path, { throwIfNoEntry: false });
    if (!s) {
      kept.delete(path);
      return read(path);
    }
    const last = kept.get(path);
    if (last && isSameFile(last, s)) {
      return last.value;
    }
    const value = read(path);
    kept.set(path, { ...seenOf(s), value });
    return value;
  };
}

/**
 * `read(...args)`, kept per process and per arguments (LRU bounded at `max` entries) while `stampOf(...args)` is the
 * same: a stamp of every file or store it reads, each its own (`readFileStamp` with its inode; a SQLite store's
 * `readStoreStamp`), never one collapsed over them. The value is shared: callers never mutate it.
 */
export function keptOver<A extends unknown[], T>(
  stampOf: (...args: A) => string,
  read: (...args: A) => T,
  max = 64
) {
  const kept = new BoundedCache<string, { stamp: string; value: T }>(max);
  return (...args: A): T => {
    const key = JSON.stringify(args);
    const stamp = stampOf(...args);
    const last = kept.get(key);
    if (last?.stamp === stamp) {
      return last.value;
    }
    const value = read(...args);
    kept.set(key, { stamp, value });
    return value;
  };
}

/** What last changed under `paths` (files or folders, walked; a missing one counts nothing): the newest mtime and the bytes in all. Stats only, no read. */
export function readChangeStamp(paths: readonly string[]) {
  let newest = 0;
  let bytes = 0;
  const visit = (path: string) => {
    const s = statSync(path, { throwIfNoEntry: false });
    if (s?.isDirectory()) {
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

/**
 * Writes whole or not at all: a temp file beside it, then a rename. A new file, so every process's kept read of it
 * (`readAppended`, `readLines`) reads it whole again: the one way to rewrite an append-only file (a migration, a test).
 */
/**
 * Publishes `path` atomically by running `write` onto a unique sibling temp file and renaming it into place,
 * unlinking the temp file if `write` or `renameSync` throws.
 */
function publishViaTemp(
  path: string,
  write: (temp: string) => void,
  unique = false
) {
  const temp = unique
    ? `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
    : `${path}.${process.pid}.tmp`;
  try {
    write(temp);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export function writeWhole(path: string, data: string | Uint8Array) {
  publishViaTemp(path, (temp) => writeFileSync(temp, data));
}

/**
 * Copies `from` to `to` atomically (using APFS clone-on-write when supported) via a sibling temp file,
 * so an interrupted copy never leaves a partial file at `to`.
 */
export function cloneFileAtomically(from: string, to: string) {
  mkdirSync(dirname(to), { recursive: true });
  publishViaTemp(
    to,
    (temp) => copyFileSync(from, temp, constants.COPYFILE_FICLONE),
    true
  );
}

/** The file at `path` opened to read, or undefined when there is none. */
function openIfThere(path: string) {
  try {
    return openSync(path, "r");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw e;
  }
}

/** Bytes `from` to `to` of the open file `fd`; a file that ends before `to` (cut since its stat) throws, keeping the last read. */
function readBytes(fd: number, from: number, to: number) {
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

/**
 * The complete lines of the open file `fd` from byte `from` to `size`, `SCAN` bytes at a time: `line` gets each line's
 * first byte and its bytes (no newline). Returns the byte just past the last newline.
 */
function readLinesAt(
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
    if (last < 0) {
      if (pos + bytes.length >= size) {
        break;
      }
      want *= 2;
      continue;
    }
    for (let i = 0, j = bytes.indexOf(10); j >= 0 && j <= last; ) {
      line(pos + i, bytes.subarray(i, j));
      i = j + 1;
      j = bytes.indexOf(10, i);
    }
    pos += last + 1;
    want = SCAN;
  }
  return pos;
}

interface Kept<F> extends Seen {
  /** The fold so far, of the bytes up to `end`. */
  acc: F;
  /** Just past the last newline read. */
  end: number;
}

/**
 * The complete lines of the open file `fd` (at `path`) folded, kept per process in `kept` (one fold per path): a grown
 * file (`isSameNode`, at least as long) is read only past the last newline read; another file (`writeWhole`), or a
 * shorter one, whole. `begin` gets the last fold (none: from the start) and returns a fold of its own, fed every new line
 * (blanks too) and then `done`. Reading and parsing finish before `done` runs; if `done` mutates the prior fold in place
 * (`readAppended` with `{ inPlace: true }`), a throw midway inside `add` leaves a half-updated fold (whereas line-parse
 * errors throw before any `add` runs).
 */
// ponytail: a writer that rewrites an append-only file in place, not through `writeWhole`, at least as long, is taken as
// grown: no code does (.claude/rules/memory.md, "A rename or a new field backfills"); checking would read the whole file again.
function readFolded<F>(
  kept: BoundedCache<string, Kept<F>>,
  path: string,
  fd: number,
  begin: (last: F | undefined) => {
    done: () => F;
    line: (at: number, bytes: Buffer) => void;
  }
): Kept<F> {
  const s = fstatSync(fd);
  const last = kept.get(path);
  if (last && isSameFile(last, s)) {
    return last;
  }
  const isGrown = last && isSameNode(last, s) && s.size >= last.end;
  const fold = begin(isGrown ? last.acc : undefined);
  const end = readLinesAt(fd, isGrown ? last.end : 0, s.size, fold.line);
  const read = { acc: fold.done(), end, ...seenOf(s) };
  kept.set(path, read);
  return read;
}

/** Every `LINE_STEP`-th line's byte is kept: a read from any line reads its block of at most that many lines. */
const LINE_STEP = 1024;
interface LineIndex {
  count: number;
  /** `starts[k]`: the byte line `k * LINE_STEP` starts at. */
  starts: number[];
}
const lineIndexes = new BoundedCache<string, Kept<LineIndex>>(64);
/** Where the open file's complete lines start (`LineIndex`), read once per process, then only its new bytes (in place). */
const readLineIndex = (path: string, fd: number) =>
  readFolded(lineIndexes, path, fd, (last) => {
    const baseCount = last?.count ?? 0;
    const addedStarts: number[] = [];
    let count = baseCount;
    return {
      done: () => {
        const ix = last ?? { count: 0, starts: [] };
        for (const start of addedStarts) {
          ix.starts.push(start);
        }
        ix.count = count;
        return ix;
      },
      line: (at) => {
        if (count % LINE_STEP === 0) {
          addedStarts.push(at);
        }
        count += 1;
      },
    };
  });

/** A file's complete lines, blanks included (`linesOf`'s count). */
export function readLineCount(path: string) {
  const fd = openIfThere(path);
  if (fd === undefined) {
    lineIndexes.delete(path);
    return 0;
  }
  try {
    return readLineIndex(path, fd).acc.count;
  } finally {
    closeSync(fd);
  }
}

/**
 * A file's complete lines from line `from` up to line `to`, through one descriptor (a file replaced meanwhile is read
 * as it was), one checkpoint block (`LINE_STEP` lines) at a time: a scan of any length holds one block, and reads the
 * whole blocks its lines are in. Iterate it to its end or break, which closes the file.
 */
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
    const { acc: ix, end } = readLineIndex(path, fd);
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

/**
 * A file's complete lines from the end backwards (`linesOf(path).reverse()`), through one descriptor in `chunkSize`-byte
 * chunks from EOF: an unterminated trailing line is ignored, and UTF-8 bytes split across chunks stay intact. Break or
 * finish iteration to close the descriptor.
 */
export function* readLinesReverse(path: string, chunkSize = SCAN) {
  const fd = openIfThere(path);
  if (fd === undefined) {
    return;
  }
  try {
    const end = lastNewlineEnd(fd, fstatSync(fd).size);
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
        if (nl < 0) {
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

const reads = new BoundedCache<string, Kept<unknown>>(512);

/** Drops every `readAppended` cache entry for `path` (keyed as `${path}\0${start}\0${add}\0${inPlace}`). */
function evictReadsFor(path: string) {
  const prefix = `${path}\0`;
  for (const key of [...reads.keys()]) {
    if (key.startsWith(prefix)) {
      reads.delete(key);
    }
  }
}

/** The 1-based line starting at byte `at` of open file `fd` (the one being read): only to name a bad line in its error. */
function lineNumberAt(fd: number, at: number) {
  const before = Buffer.alloc(at);
  readSync(fd, before, 0, at, 0);
  return before.filter((b) => b === 10).length + 1;
}

/** One JSON line of `path` parsed by `schema`; a bad line throws, named by its file and line (`at` is its byte offset). */
export function parseLineAt<T>(
  path: string,
  fd: number,
  at: number,
  text: string,
  schema: z.ZodType<T>
): T {
  try {
    return schema.parse(JSON.parse(text));
  } catch (error) {
    throw new Error(
      `${path} line ${lineNumberAt(fd, at)}: ${
        error instanceof z.ZodError
          ? error.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; ")
          : String(error)
      }`,
      { cause: error }
    );
  }
}

/**
 * An append-only file as `add` folds its rows, kept per process (`readFolded`, LRU bounded): a read parses only the
 * complete lines appended since the last one; a file replaced or rewritten (`writeWhole`) is read whole again. With
 * `inPlace: false` (default), appends call `start(before)` for snapshot isolation; with `inPlace: true`, appends
 * validate all new lines first, then mutate the kept fold in place with no full-fold copy (callers treat it as read-only).
 */
export function readAppended<T, F>(
  path: string,
  schema: z.ZodType<T>,
  start: (last?: F) => F,
  add: (acc: F, row: T) => void,
  options?: { inPlace?: boolean }
): F {
  const inPlace = Boolean(options?.inPlace);
  const kept = reads as unknown as BoundedCache<string, Kept<F>>;
  const key = `${path}\0${start}\0${add}\0${inPlace}`;
  const s = statSync(path, { throwIfNoEntry: false });
  const last = kept.get(key);
  if (s && last && isSameFile(last, s)) {
    return last.acc;
  }
  const fd = openIfThere(path);
  if (fd === undefined) {
    kept.delete(key);
    return start();
  }
  try {
    return readFolded(kept, key, fd, (before) => {
      const lines: { at: number; text: string }[] = [];
      return {
        // Parsed before any is added: a bad line throws, named by its file and line, and leaves the last read as it was.
        done: () => {
          const rows = lines.map(({ at, text }) =>
            parseLineAt(path, fd, at, text, schema)
          );
          let acc: F;
          if (before === undefined) {
            acc = start();
          } else if (inPlace) {
            acc = before;
          } else {
            acc = start(before);
          }
          for (const r of rows) {
            add(acc, r);
          }
          return acc;
        },
        line: (at, bytes) => {
          if (bytes.length > 0) {
            lines.push({ at, text: bytes.toString("utf8") });
          }
        },
      };
    }).acc;
  } finally {
    closeSync(fd);
  }
}

/** Durable cursor for a JSONL file: inode, birth time, complete-line byte offset, file stat, and tail digest before `offset`. */
export interface FileCursor extends Seen {
  /** Byte offset just past the last complete `\n` consumed. */
  offset: number;
  /** sha256 (16 hex) of up to the last `TAIL_DIGEST_BYTES` ending at `offset`; `""` when `offset === 0`. */
  tailDigest: string;
}

const TAIL_DIGEST_BYTES = 4096;

function tailDigestOf(fd: number, offset: number): string {
  if (offset <= 0) {
    return "";
  }
  const from = Math.max(0, offset - TAIL_DIGEST_BYTES);
  return digest("sha256", readBytes(fd, from, offset), 16);
}

/**
 * Reads complete JSONL rows of `path` appended past `cursor` (built on `readLinesAt` and `Seen`).
 * Advances `offset` only to the last `\n`; detects replacement (`ino`/`birthtimeMs`), truncation (`size < offset`),
 * and same-inode in-place rewrites (`tailDigest` mismatch), returning `reset: true` and re-reading from 0.
 * Cross-process torn-tail repair (`repairTornTailAndAppend`) resumes cleanly at `offset` and skips nothing.
 */
export function readLogSince<T>(
  path: string,
  cursor: FileCursor | undefined,
  schema: z.ZodType<T>
): { cursor: FileCursor | undefined; reset: boolean; rows: T[] } {
  const st = statSync(path, { throwIfNoEntry: false });
  if (!st) {
    return { cursor: undefined, reset: cursor !== undefined, rows: [] };
  }
  if (cursor && isSameFile(cursor, st)) {
    return { cursor, reset: false, rows: [] };
  }
  const fd = openIfThere(path);
  if (fd === undefined) {
    return { cursor: undefined, reset: cursor !== undefined, rows: [] };
  }
  try {
    const s = fstatSync(fd);
    const canResume =
      cursor !== undefined &&
      isSameNode(cursor, s) &&
      s.size >= cursor.offset &&
      (cursor.offset === 0 ||
        tailDigestOf(fd, cursor.offset) === cursor.tailDigest);
    const from = canResume ? cursor.offset : 0;
    const raw: { at: number; text: string }[] = [];
    const end = readLinesAt(fd, from, s.size, (at, bytes) => {
      if (bytes.length > 0) {
        raw.push({ at, text: bytes.toString("utf8") });
      }
    });
    const rows = raw.map(({ at, text }) =>
      parseLineAt(path, fd, at, text, schema)
    );
    const next: FileCursor = {
      ...seenOf(s),
      offset: end,
      tailDigest:
        end === from && canResume ? cursor.tailDigest : tailDigestOf(fd, end),
    };
    return { cursor: next, reset: !canResume, rows };
  } finally {
    closeSync(fd);
  }
}

/**
 * Reads only new or replaced `.jsonl` files in `dir` relative to `cursors` (one `FileCursor` per filename).
 * Unchanged files cost a single `statSync`; removed filenames are returned in `removed`.
 */
export function readFolderSince<T>(
  dir: string,
  cursors: ReadonlyMap<string, FileCursor>,
  schema: z.ZodType<T>,
  ext = ".jsonl"
): {
  changed: { cursor: FileCursor; name: string; reset: boolean; rows: T[] }[];
  removed: string[];
} {
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((n) => n.endsWith(ext))
      .sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return { changed: [], removed: [...cursors.keys()].sort() };
    }
    throw e;
  }
  const present = new Set(names);
  const removed = [...cursors.keys()].filter((n) => !present.has(n)).sort();
  const changed: {
    cursor: FileCursor;
    name: string;
    reset: boolean;
    rows: T[];
  }[] = [];
  for (const name of names) {
    const prev = cursors.get(name);
    const got = readLogSince(join(dir, name), prev, schema);
    if (!got.cursor) {
      if (prev) {
        removed.push(name);
      }
      continue;
    }
    if (
      got.reset ||
      got.rows.length > 0 ||
      !prev ||
      !isSameFile(prev, got.cursor)
    ) {
      changed.push({
        cursor: got.cursor,
        name,
        reset: got.reset,
        rows: got.rows,
      });
    }
  }
  return { changed, removed };
}
/** Writes a small JSON state file (the schedule's), its folder made if missing: whole or not at all (a sibling, renamed). */
export function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const part = `${path}.${process.pid}.tmp`;
  writeFileSync(part, `${JSON.stringify(value)}\n`);
  renameSync(part, path);
}
/** Whether `path` exists: false only when it doesn't; throws when it can't be told (access denied), unlike `existsSync`. */
export const isThere = (path: string) =>
  statSync(path, { throwIfNoEntry: false }) !== undefined;

/** A small JSON state file, or undefined when it is missing or unreadable. */
export function readJson<T>(path: string): T | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}
/** Byte offset just past the last `\n` in `fd` (0 when none), scanning backwards in `SCAN`-byte chunks. */
function lastNewlineEnd(fd: number, size: number) {
  let pos = size;
  while (pos > 0) {
    const start = Math.max(0, pos - SCAN);
    const chunk = readBytes(fd, start, pos);
    const nl = chunk.lastIndexOf(10);
    if (nl >= 0) {
      return start + nl + 1;
    }
    pos = start;
  }
  return 0;
}

/** Whether an open descriptor currently ends with an unterminated trailing line (non-empty and last byte !== `\n`). */
function isTailTorn(fd: number) {
  const { size } = fstatSync(fd);
  if (size === 0) {
    return { size: 0, torn: false };
  }
  const last = Buffer.alloc(1);
  if (readSync(fd, last, 0, 1, size - 1) !== 1 || last[0] === 10) {
    return { size, torn: false };
  }
  return { size, torn: true };
}

/** Whether `path` currently has a torn tail, checked lock-free in O(1) (1-byte read at EOF). */
function hasTornTail(path: string) {
  const fd = openIfThere(path);
  if (fd === undefined) {
    return false;
  }
  try {
    return isTailTorn(fd).torn;
  } finally {
    closeSync(fd);
  }
}

/** Acquires a sibling repair lock for `path` with a bounded spin (up to 10 s). */
function takeRepairLock(lock: string) {
  for (let i = 0; ; i += 1) {
    const owner = takeOwned(lock, "jsonl-repair");
    if (owner) {
      return owner;
    }
    if (i >= 1000) {
      throw new Error(`jsonl repair lock held for 10 s: ${lock}`);
    }
    Bun.sleepSync(10);
  }
}

/**
 * Repairs an unterminated tail on `path` under a sibling repair lock, re-checking after taking the lock so concurrent
 * appenders never truncate away another process's committed row or duplicate `.torn` entries, then appends `payload`.
 */
function repairTornTailAndAppend(path: string, payload: string) {
  const lock = `${path}.repair.lock`;
  const owner = takeRepairLock(lock);
  try {
    let fd: number;
    try {
      fd = openSync(path, "r+");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") {
        appendFileSync(path, payload);
        return;
      }
      throw e;
    }
    try {
      const state = isTailTorn(fd);
      if (state.torn) {
        const end = lastNewlineEnd(fd, state.size);
        const torn = readBytes(fd, end, state.size);
        appendFileSync(
          `${path}.torn`,
          Buffer.concat([torn, Buffer.from("\n")])
        );
        ftruncateSync(fd, end);
        evictReadsFor(path);
        lineIndexes.delete(path);
      }
    } finally {
      closeSync(fd);
    }
    appendFileSync(path, payload);
  } finally {
    releasePath(lock, owner);
  }
}

/**
 * Appends validated rows, one per line. Synchronous, so nothing runs between a read of the file and the line it allows
 * (an agent task's claim). Recovers a torn trailing partial line before appending (quarantined in `${path}.torn`).
 */
export function appendJsonl<T>(path: string, schema: z.ZodType<T>, rows: T[]) {
  if (rows.length > 0) {
    const payload = rows
      .map((r) => `${JSON.stringify(schema.parse(r))}\n`)
      .join("");
    mkdirSync(dirname(path), { recursive: true });
    if (hasTornTail(path)) {
      repairTornTailAndAppend(path, payload);
      return;
    }
    appendFileSync(path, payload);
  }
}
/** When a file under `dir` last changed, entries named in `skip` aside (ms; 0: no file). */
export const newestIn = (dir: string, skip: string[] = []): number =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((e) => !skip.includes(e.name))
        .reduce((m, e) => {
          const p = join(dir, e.name);
          return Math.max(
            m,
            e.isDirectory()
              ? newestIn(p, skip)
              : // Gone since the listing (an atomic write's rename): it no longer counts.
                (statSync(p, { throwIfNoEntry: false })?.mtimeMs ?? 0)
          );
        }, 0)
    : 0;
/** The files of a folder with that extension, by name (observations/: one `.jsonl` per month). */
export const filesIn = async (dir: string, ext = ".jsonl") =>
  (await readdir(dir).catch(() => [] as string[]))
    .filter((n) => n.endsWith(ext))
    .sort();
/** Removes the `.json` files of `dir` whose path is not in `keep` (a rebuilt-whole folder: git keeps them); how many. */
export async function removeAllBut(dir: string, keep: ReadonlySet<string>) {
  const gone = (await filesIn(dir, ".json"))
    .map((f) => join(dir, f))
    .filter((path) => !keep.has(path));
  await Promise.all(gone.map((path) => rm(path)));
  return gone.length;
}

/** `why`, unless this process can open `path` (macOS refuses a protected file without Full Disk Access). */
export function unreadable(path: string, why: string) {
  try {
    closeSync(openSync(path, "r"));
  } catch {
    return why;
  }
}
export const FULL_DISK = "Full Disk Access for Life";
