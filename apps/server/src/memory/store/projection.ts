import type { Database, SQLQueryBindings } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";

import { z } from "zod";

import type { FileCursor } from "../../core/jsonl";
import { readFolderSince, readLogSince } from "../../core/jsonl";
import { withSyncLock } from "../../core/lock";
import { openWritable } from "../../core/sqlite";

// The one JSONL→SQLite mirror: a derived store holds its rows beside a cursor per source file (`projection_cursors`),
// and each sync applies only the complete lines past that cursor, rows and cursor in one `BEGIN IMMEDIATE`. A torn
// tail waits for its newline. A file resets (`reset: true`, read again from 0) on exactly: a new inode or birth time,
// a file shorter than the cursor, or a change in the last 4,096 bytes before the cursor (`readLogSince`). The
// store itself is disposable: a version mismatch or a corrupt file rebuilds it empty, and the next sync refills it.

const ENGINE_SCHEMA = `
create table if not exists projection_cursors (
  path text primary key,
  ino integer not null,
  birthtime_ms real not null,
  mtime_ms real not null,
  size integer not null,
  offset integer not null,
  tail_digest text not null
);
create table if not exists projection_stamps (name text primary key, value text not null);`;

const REBUILD_SQLITE =
  /SQLITE_NOTADB|SQLITE_CORRUPT|SQLITE_IOERR_SHORT_READ|not a database|malformed|no such (table|column)|has no column named/i;
/** A store error its rebuild cures: a corrupt or foreign file, or tables another build left. */
export const isRebuildable = (e: unknown) => {
  const { code = "", message = "" } = (e ?? {}) as {
    code?: string;
    message?: string;
  };
  return REBUILD_SQLITE.test(code) || REBUILD_SQLITE.test(message);
};

const BUSY_SQLITE = /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i;
/** Whether `e` is SQLite saying another connection held the write lock past the wait. */
export const isBusy = (e: unknown) => {
  const { code = "", message = "" } = (e ?? {}) as {
    code?: string;
    message?: string;
  };
  return BUSY_SQLITE.test(code) || BUSY_SQLITE.test(message);
};

/** The store's `pragma user_version`: 0 for one never stamped. */
export const readUserVersion = (db: Database): number =>
  db.query<{ user_version: number }, []>("pragma user_version").get()
    ?.user_version ?? 0;

/** Deletes the store's files (it, its WAL and shared memory): the caller holds its sibling `.lock`. */
export function removeProjection(path: string) {
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${path}${suffix}`, { force: true });
  }
}

/** Drops every table of the store and makes it again empty at `version`, cursors and stamps too: the caller's transaction. */
export function recreateProjection(
  db: Database,
  schema: string,
  version: number
) {
  const tables = db
    .query<[string], []>(
      "select name from pragma_table_list where schema = 'main' and type in ('table', 'virtual') and name not like 'sqlite_%'"
    )
    .values();
  for (const [t] of tables) {
    if (typeof t === "string") {
      db.run(`drop table if exists "${t}"`);
    }
  }
  db.run(ENGINE_SCHEMA);
  db.run(schema);
  db.run(`pragma user_version = ${version}`);
}

/**
 * Opens the projection store `path` (WAL) at `version` (`user_version`) with the caller's `schema`: another version is
 * dropped and recreated empty in one transaction (`rebuilt`), except, with `keepNewer`, a newer build's store, returned
 * untouched (`newer`: its owner folds instead); a corrupt file is deleted under its sibling `.lock` (`isLockHeld`: the
 * caller already holds it) and rebuilt.
 */
export function openProjection(
  path: string,
  o: {
    busyMs?: number;
    isLockHeld?: boolean;
    keepNewer?: boolean;
    schema: string;
    version: number;
  }
): { db: Database; newer: boolean; rebuilt: boolean } {
  const busyMs = o.busyMs ?? 10_000;
  mkdirSync(dirname(path), { recursive: true });
  if (!existsSync(path)) {
    // Sidecars left by a deleted store would be read as its state.
    rmSync(`${path}-wal`, { force: true });
    rmSync(`${path}-shm`, { force: true });
  }
  const init = () => {
    const db = openWritable(path, busyMs);
    try {
      db.run("pragma synchronous = normal");
      const at = readUserVersion(db);
      if (at === o.version || (o.keepNewer === true && at > o.version)) {
        return { db, newer: at > o.version, rebuilt: false };
      }
      const rebuilt = db
        .transaction(() => {
          const now = readUserVersion(db);
          if (now === o.version || (o.keepNewer === true && now > o.version)) {
            return false;
          }
          recreateProjection(db, o.schema, o.version);
          return true;
        })
        .immediate();
      return { db, newer: readUserVersion(db) > o.version, rebuilt };
    } catch (error) {
      db.close();
      throw error;
    }
  };
  try {
    return init();
  } catch (error) {
    if (!isRebuildable(error)) {
      throw error;
    }
    const again = () => {
      removeProjection(path);
      return init();
    };
    return o.isLockHeld === true
      ? again()
      : withSyncLock(`${path}.lock`, again, 10, busyMs);
  }
}

interface CursorRow {
  birthtime_ms: number;
  ino: number;
  mtime_ms: number;
  offset: number;
  path: string;
  size: number;
  tail_digest: string;
}
const CURSOR_COLUMNS =
  "path, ino, birthtime_ms, mtime_ms, size, offset, tail_digest";
const cursorOf = (r: CursorRow): FileCursor => ({
  birthtimeMs: r.birthtime_ms,
  ino: r.ino,
  mtimeMs: r.mtime_ms,
  offset: r.offset,
  size: r.size,
  tailDigest: r.tail_digest,
});

function readCursor(db: Database, path: string) {
  const r = db
    .query<CursorRow, [string]>(
      `select ${CURSOR_COLUMNS} from projection_cursors where path = ?`
    )
    .get(path);
  return r ? cursorOf(r) : undefined;
}

const folderPrefix = (dir: string, separator: string) =>
  dir.endsWith(separator) ? dir : `${dir}${separator}`;

export function readCursorsUnder(db: Database, dir: string, separator = sep) {
  const prefix = folderPrefix(dir, separator);
  const rows = db
    .query<CursorRow, [string, string]>(
      `select ${CURSOR_COLUMNS} from projection_cursors where path >= ? and path < ?`
    )
    .all(prefix, `${prefix}\uFFFF`);
  return new Map(rows.map((r) => [r.path.slice(prefix.length), cursorOf(r)]));
}

function writeCursor(db: Database, path: string, c: FileCursor | undefined) {
  if (!c) {
    db.run("delete from projection_cursors where path = ?", [path]);
    return;
  }
  db.run(
    `insert or replace into projection_cursors (${CURSOR_COLUMNS}) values (?, ?, ?, ?, ?, ?, ?)`,
    [path, c.ino, c.birthtimeMs, c.mtimeMs, c.size, c.offset, c.tailDigest]
  );
}

const isSameCursor = (a: FileCursor | undefined, b: FileCursor | undefined) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.ino === b.ino &&
    a.birthtimeMs === b.birthtimeMs &&
    a.offset === b.offset &&
    a.tailDigest === b.tailDigest);

const isStatCurrent = (
  file: string,
  cursor: FileCursor | undefined
): boolean => {
  try {
    const st = statSync(file);
    return (
      cursor !== undefined &&
      st.ino === cursor.ino &&
      st.birthtimeMs === cursor.birthtimeMs &&
      st.mtimeMs === cursor.mtimeMs &&
      st.size === cursor.size &&
      st.size === cursor.offset
    );
  } catch {
    return cursor === undefined;
  }
};

/** Lock-free read-only check: true only if `file` was created, removed, or changed since its stored cursor. */
export function isFileSyncNeeded(
  db: Database,
  file: string,
  as = file
): boolean {
  return !isStatCurrent(file, readCursor(db, as));
}

/** Lock-free read-only check: true only if any `.jsonl` file in `dir` was added, removed, or changed since its stored cursor. */
export function isFolderSyncNeeded(
  db: Database,
  dir: string,
  as = dir
): boolean {
  const cursors = readCursorsUnder(db, as);
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return cursors.size > 0;
  }
  if (names.length !== cursors.size) {
    return true;
  }
  for (const name of names) {
    if (!isStatCurrent(join(dir, name), cursors.get(name))) {
      return true;
    }
  }
  return false;
}

/**
 * `file`'s lines past its stored cursor, nothing written: for a projection that derives first and commits later, then
 * passes the cursor it read to `advanceCursor` in the transaction that writes what it derived (a later append waits).
 * `as`: the cursor's own name, when several readers of one store each keep theirs for the same file.
 */
export const peekFile = <T>(
  db: Database,
  file: string,
  schema: z.ZodType<T>,
  as = file
) => readLogSince(file, readCursor(db, as), schema);

/** Stores `file`'s cursor (named `as`) as `peekFile` read it (none: the file is gone), in the caller's transaction. */
export const advanceCursor = (
  db: Database,
  file: string,
  cursor: FileCursor | undefined,
  as = file
) => writeCursor(db, as, cursor);

/** `peekFile` over every `.jsonl` file of `dir`, its cursors named under `as`. */
export const peekFolder = <T>(
  db: Database,
  dir: string,
  schema: z.ZodType<T>,
  as = dir
) => readFolderSince(dir, readCursorsUnder(db, as), schema);

/** Stores the cursors `peekFolder` read (a file gone: its cursor dropped), in the caller's transaction. */
export function advanceFolder(
  db: Database,
  as: string,
  scan: Pick<ReturnType<typeof readFolderSince>, "changed" | "removed">
) {
  for (const name of scan.removed) {
    writeCursor(db, join(as, name), undefined);
  }
  for (const f of scan.changed) {
    writeCursor(db, join(as, f.name), f.cursor);
  }
}

/** Forgets `path`'s cursor (a file, or every file of a folder): its next sync reads it from 0 with `reset: true`. */
export function forgetCursor(db: Database, path: string, separator = sep) {
  const prefix = folderPrefix(path, separator);
  db.run(
    "delete from projection_cursors where path = ? or (path >= ? and path < ?)",
    [path, prefix, `${prefix}\uFFFF`]
  );
}

/**
 * Applies the complete lines of `file` past its stored cursor: `apply(rows, reset)` (`reset`: the file is new, has a
 * new inode or birth time, is shorter than the cursor, or changed in the last 4,096 bytes before it, so the caller
 * drops what it derived from it first), then the cursor, in one
 * `BEGIN IMMEDIATE`; a throw leaves both as they were. Lines are read before the write lock and reused when no other
 * process moved the cursor meanwhile. `apply` returning `"rebuild"` (its rows can't grow what it holds) gets the whole
 * file again, `reset: true`, in the same transaction. A file whose stat alone moved applies
 * nothing and keeps its new stat, so `isFileSyncNeeded` answers false again. Whether anything was applied.
 */
export function syncFile<T>(
  db: Database,
  file: string,
  schema: z.ZodType<T>,
  apply: (rows: readonly T[], reset: boolean) => unknown
): boolean {
  const before = readCursor(db, file);
  const pre = readLogSince(file, before, schema);
  // The same cursor object back: the file's stat did not move either.
  if (pre.cursor === before) {
    return false;
  }
  return db
    .transaction(() => {
      const now = readCursor(db, file);
      let got = isSameCursor(now, before)
        ? pre
        : readLogSince(file, now, schema);
      if (!got.reset && got.rows.length === 0) {
        writeCursor(db, file, got.cursor);
        return false;
      }
      if (apply(got.rows, got.reset) === "rebuild") {
        got = readLogSince(file, undefined, schema);
        if (apply(got.rows, true) === "rebuild") {
          throw new Error(`${file}: a rebuild from its first line asked again`);
        }
      }
      writeCursor(db, file, got.cursor);
      return true;
    })
    .immediate();
}

/**
 * `syncFile` over every `.jsonl` file of `dir`, in one `BEGIN IMMEDIATE`: `rows(name, rows, reset)` per changed file,
 * `removed(name)` per file gone since (its cursor dropped), then `done()` once, all in that transaction. Whether anything
 * was applied.
 */
export function syncFolder<T>(
  db: Database,
  dir: string,
  schema: z.ZodType<T>,
  apply: {
    done?: () => void;
    removed: (name: string) => void;
    rows: (name: string, rows: readonly T[], reset: boolean) => void;
  }
): boolean {
  const pre = readFolderSince(dir, readCursorsUnder(db, dir), schema);
  if (pre.changed.length === 0 && pre.removed.length === 0) {
    return false;
  }
  return db
    .transaction(() => {
      const { changed, removed } = readFolderSince(
        dir,
        readCursorsUnder(db, dir),
        schema
      );
      for (const name of removed) {
        apply.removed(name);
        writeCursor(db, join(dir, name), undefined);
      }
      for (const file of changed) {
        apply.rows(file.name, file.rows, file.reset);
        writeCursor(db, join(dir, file.name), file.cursor);
      }
      if (changed.length === 0 && removed.length === 0) {
        return false;
      }
      apply.done?.();
      return true;
    })
    .immediate();
}

/** A stamp the store keeps beside its rows (what its projection was built over), or undefined. */
export const readProjectionStamp = (db: Database, name: string) =>
  db
    .query<{ value: string }, [string]>(
      "select value from projection_stamps where name = ?"
    )
    .get(name)?.value;

export function writeProjectionStamp(
  db: Database,
  name: string,
  value: string
) {
  db.run("insert or replace into projection_stamps values (?, ?)", [
    name,
    value,
  ]);
}

/** A projection's membership test over one JSON list argument: `where x ${IN}`. */
export const IN = "in (select value from json_each(?))";

/** The `id` column of `sql`'s rows. */
export const idsOf = (db: Database, sql: string, ...args: SQLQueryBindings[]) =>
  db
    .query<{ id: string }, SQLQueryBindings[]>(sql)
    .all(...args)
    .map((r) => r.id);

/** Build a hoisted decoder for stored `raw_json` columns on hot-path SQLite index reads. */
export const rawRowDecoderOf = <T>(): ((raw: string) => T) => {
  const schema = z.custom<T>();
  return (raw: string): T => {
    const parsed: unknown = JSON.parse(raw);
    return schema.parse(parsed);
  };
};

/** The `raw_json` column of `sql`'s rows, each line as it was mirrored. */
export const rawRowsOf = <T>(
  db: Database,
  sql: string,
  ...args: SQLQueryBindings[]
): T[] => {
  const schema = z.custom<T>();
  return db
    .query<{ raw_json: string }, SQLQueryBindings[]>(sql)
    .all(...args)
    .map((r) => {
      const parsed: unknown = JSON.parse(r.raw_json);
      return schema.parse(parsed);
    });
};
