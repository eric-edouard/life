import {
  appendFileSync,
  closeSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  readdirSync,
  readSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { BoundedCache } from "./cached";
import {
  forgetLines,
  lastNewlineEnd,
  linesOf,
  openIfThere,
  readBytes,
  readLinesAt,
} from "./file-lines";
import type { FileStamp } from "./file-stamp";
import { isSameFile, isSameNode, seenOf } from "./file-stamp";
import { digest } from "./hash";
import { withSyncLock } from "./lock";
import { errorCodeOf } from "./thrown-error";

/** One JSONL row, with the caller's strict schema; errors are never silently discarded. */
export const parseJsonlLine = <T>(text: string, schema: z.ZodType<T>): T =>
  schema.parse(JSON.parse(text));

/** Records whose writer guarantees complete lines; blank separators hold no row. */
export const parseJsonlLines = <T>(
  lines: readonly string[],
  schema: z.ZodType<T>
) => lines.filter(Boolean).map((line) => parseJsonlLine(line, schema));

/** The explicitly lenient state queues: a malformed/torn row has never been work to execute. */
export const parseLenientJsonlLines = <T>(
  lines: readonly string[],
  schema: z.ZodType<T>
) =>
  lines.flatMap((line) => {
    try {
      return [parseJsonlLine(line, schema)];
    } catch {
      return [];
    }
  });

/** Every complete row of a file code rewrites. Append-only readers use readAppended. */
export const rowsOf = <T>(path: string, schema: z.ZodType<T>) =>
  parseJsonlLines(linesOf(path), schema);

/**
 * What the folds may hold, by the bytes of what they keep. Files read in turn that together pass it each evict the next,
 * so every pass parses them all again: far more memory than holding them. Keep it well above what the repeated reads
 * hold, and have a fold `keep` only what its readers use before raising it.
 */
const FOLDS_BYTES_MAX = 128 * 1024 * 1024;
const reads = new BoundedCache<
  string,
  { acc: unknown; bytes: number; cursor: FileCursor }
>(512, undefined, FOLDS_BYTES_MAX);

/** Drops every `readAppended` cache entry for `path` (keyed as `${path}\0${start}\0${add}`). */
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

const formatLineError = (
  path: string,
  fd: number,
  at: number,
  error: unknown
): Error =>
  new Error(
    `${path} line ${lineNumberAt(fd, at)}: ${
      error instanceof z.ZodError
        ? error.issues
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; ")
        : String(error)
    }`,
    { cause: error }
  );

/** One JSON line of `path` parsed by `schema`; a bad line throws, named by its file and line (`at` is its byte offset). */
export function parseLineAt<T>(
  path: string,
  fd: number,
  at: number,
  text: string,
  schema: z.ZodType<T>
): T {
  try {
    return parseJsonlLine(text, schema);
  } catch (error) {
    throw formatLineError(path, fd, at, error);
  }
}

export interface AppendedMatchFold<T, F> {
  add: (acc: F, row: T) => void;
  /** Filter on each parsed JSON value before Zod validation; unmatched valid JSON values are skipped and excluded from cache weight. */
  isMatch: (parsed: unknown) => boolean;
  /** What of a matched row stays in memory, when its readers use only part of it: it alone is folded and weighed. */
  keep?: (row: T) => T;
  /** Cache partition tag (must be unique per filter predicate and `keep`). */
  key: string;
  start: () => F;
}

type RowFilter<T> = Pick<AppendedMatchFold<T, unknown>, "isMatch" | "keep">;

const SKIP = Symbol("skip");

const parseMatchedLine =
  <T>(
    path: string,
    schema: z.ZodType<T>,
    { isMatch, keep }: RowFilter<T>,
    onMatched: (byteLength: number) => void
  ) =>
  (
    text: string,
    at: number,
    fd: number,
    byteLength: number
  ): T | typeof SKIP => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw formatLineError(path, fd, at, error);
    }
    if (!isMatch(parsed)) {
      return SKIP;
    }
    let row: T;
    try {
      row = schema.parse(parsed);
    } catch (error) {
      throw formatLineError(path, fd, at, error);
    }
    const kept = keep ? keep(row) : row;
    onMatched(
      (keep ? Buffer.byteLength(JSON.stringify(kept)) : byteLength) + 1
    );
    return kept;
  };

const readFoldRows = <T>(
  path: string,
  cursor: FileCursor | undefined,
  schema: z.ZodType<T>,
  { isMatch, keep }: Partial<RowFilter<T>>
): LogRead<T> & { matchedBytes: number } => {
  if (isMatch === undefined) {
    return { ...readLogSince(path, cursor, schema), matchedBytes: 0 };
  }
  let matchedBytes = 0;
  const got = readLogWith(
    path,
    cursor,
    parseMatchedLine(path, schema, { isMatch, keep }, (n) => {
      matchedBytes += n;
    })
  );
  return { ...got, matchedBytes };
};

const foldAppended = <T, F>(
  path: string,
  schema: z.ZodType<T>,
  fold: {
    add: (acc: F, row: T) => void;
    key?: string;
    start: () => F;
  } & Partial<RowFilter<T>>
): F => {
  const key = `${path}\0${fold.start.toString()}\0${fold.add.toString()}${fold.key === undefined ? "" : `\0${fold.key}`}`;
  const last = reads.get(key) as
    | { acc: F; bytes: number; cursor: FileCursor }
    | undefined;
  const { cursor, matchedBytes, reset, rows } = readFoldRows(
    path,
    last?.cursor,
    schema,
    fold
  );
  if (cursor === undefined) {
    reads.delete(key);
    return fold.start();
  }
  const acc = !reset && last !== undefined ? last.acc : fold.start();
  try {
    for (const row of rows) {
      fold.add(acc, row);
    }
  } catch (error) {
    reads.delete(key);
    throw error;
  }
  if (cursor !== last?.cursor) {
    const bytes =
      fold.isMatch === undefined
        ? cursor.offset
        : (!reset && last !== undefined ? last.bytes : 0) + matchedBytes;
    reads.set(key, { acc, bytes, cursor }, bytes);
  }
  return acc;
};

/** A stamp-keyed, byte-bounded fold over the shared cursor reader; rows validate before the prior fold changes. */
export function readAppended<T, F>(
  path: string,
  schema: z.ZodType<T>,
  start: () => F,
  add: (acc: F, row: T) => void
): F {
  return foldAppended(path, schema, { add, start });
}

/** A filtered `readAppended` fold that skips unmatched valid JSON lines before Zod validation and weighs only what it keeps of the matched ones. */
export const readAppendedMatching = <T, F>(
  path: string,
  schema: z.ZodType<T>,
  fold: AppendedMatchFold<T, F>
): F => foldAppended(path, schema, fold);

/** Durable cursor for a JSONL file: inode, birth time, complete-line byte offset, file stat, and tail digest before `offset`. */
export interface FileCursor extends FileStamp {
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

interface LogRead<T> {
  cursor: FileCursor | undefined;
  reset: boolean;
  rows: T[];
}

/**
 * Reads complete JSONL rows of `path` appended past `cursor` (built on `readLinesAt` and `Seen`).
 * Advances `offset` only to the last `\n`; detects replacement (`ino`/`birthtimeMs`), truncation (`size < offset`),
 * and same-inode in-place rewrites (`tailDigest` mismatch), returning `reset: true` and re-reading from 0.
 * With "tail", initial and reset reads skip history up to the last newline, leaving partial rows for completion.
 * Cross-process torn-tail repair (`repairTornTailAndAppend`) resumes cleanly at `offset` and skips nothing.
 * ponytail: an in-place edit is seen only within the last 4,096 bytes before `offset` (`TAIL_DIGEST_BYTES`); an
 * earlier same-size edit keeps the cursor. Appends only is the contract; a whole-file digest is the upgrade.
 */
export const readLogSince = <T>(
  path: string,
  cursor: FileCursor | undefined,
  schema: z.ZodType<T>,
  onReset: "replay" | "tail" = "replay"
): LogRead<T> =>
  readLogWith(
    path,
    cursor,
    (text, at, fd) => parseLineAt(path, fd, at, text, schema),
    onReset
  );

const readLogWith = <T>(
  path: string,
  cursor: FileCursor | undefined,
  rowOf: (
    text: string,
    at: number,
    fd: number,
    byteLength: number
  ) => T | typeof SKIP,
  onReset?: "replay" | "tail"
): LogRead<T> => {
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
    const rows: T[] = [];
    const end =
      !canResume && onReset === "tail"
        ? lastNewlineEnd(fd, s.size)
        : readLinesAt(fd, from, s.size, (at, bytes) => {
            if (bytes.length > 0) {
              const row = rowOf(bytes.toString("utf8"), at, fd, bytes.length);
              if (row !== SKIP) {
                rows.push(row);
              }
            }
          });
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
};

/** New/replaced JSONL files and removed names; an unchanged file costs one stat. */
export function readFolderSince<T>(
  dir: string,
  cursors: ReadonlyMap<string, FileCursor>,
  schema: z.ZodType<T>
): {
  changed: { cursor: FileCursor; name: string; reset: boolean; rows: T[] }[];
  removed: string[];
} {
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((n) => n.endsWith(".jsonl"))
      .sort();
  } catch (error) {
    if (errorCodeOf(error) === "ENOENT") {
      return { changed: [], removed: [...cursors.keys()].sort() };
    }
    throw error;
  }
  const present = new Set(names);
  const removed = [...cursors.keys()].filter((n) => !present.has(n)).sort();
  const changed: ReturnType<typeof readFolderSince<T>>["changed"] = [];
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
      changed.push({ ...got, cursor: got.cursor, name });
    }
  }
  return { changed, removed };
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

/** Rechecking under the repair lock protects other appenders' committed rows and quarantines a torn tail once. */
function repairTornTailAndAppend(path: string, payload: string) {
  return withSyncLock(`${path}.repair.lock`, () => {
    const fd = openIfThere(path, "r+");
    if (fd !== undefined) {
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
          forgetLines(path);
        }
      } finally {
        closeSync(fd);
      }
    }
    appendFileSync(path, payload);
  });
}

/** Synchronous validated appends protect read/claim ordering; torn bytes are quarantined in `${path}.torn`. */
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
