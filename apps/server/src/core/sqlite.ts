import { constants, Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { BoundedCache } from "./cached";
import { clock } from "./clock";
import { fullDiskErrorOf, hasFullDiskAccessFor } from "./file-access";
import { errorCodeOf } from "./thrown-error";

/**
 * A SQLite store opened to write, in WAL mode. The wait comes first: a reader rebuilding the WAL index just after
 * the last connection closed otherwise makes the next statement fail at once with "database is locked". A file that is
 * no database fails here, on the journal mode: closed first, or its rebuild can't delete it on Windows.
 */
export function openWritable(
  path: string,
  busyMs = 5000,
  options?: ConstructorParameters<typeof Database>[1]
) {
  const db = new Database(path, options);
  try {
    db.run(`pragma busy_timeout = ${busyMs}`);
    db.run("pragma journal_mode = wal");
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/**
 * A SQLite store opened to read, never to write: an app's store, Life's archive or its search index, which their
 * writers update meanwhile. It waits up to 5 s for a writer instead of failing at once with "database is locked",
 * which readers running side by side (the bench's runs, the night beside the archive) otherwise hit. A store macOS
 * guards is refused before the open while Full Disk Access is off (`hasFullDiskAccessFor`).
 */
export function openReadOnly(path: string) {
  if (!hasFullDiskAccessFor(path)) {
    throw fullDiskErrorOf(basename(path));
  }
  const db = new Database(path, { readonly: true });
  try {
    db.run("pragma busy_timeout = 5000");
    db.run("pragma cache_size = -2048");
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/** Required tables and column names for an external SQLite store (validated once per open connection). */
export type StoreShape = Record<string, readonly string[]>;

/** Raised when an external app or OS SQLite store no longer has the tables or columns Life expects. */
export class StoreShapeError extends Error {
  readonly store: string;
  constructor(store: string, message: string) {
    super(`${store}: schema drift — ${message}`);
    this.name = "StoreShapeError";
    this.store = store;
  }
}

const validatedShapes = new WeakMap<Database, Set<string>>();

/**
 * Verifies once per open connection that `db` has every table and column named in `shape` (case-insensitive, matching
 * SQLite's identifier rules). Throws `StoreShapeError` on drift.
 */
export function assertSqliteShape(
  db: Database,
  store: string,
  shape: StoreShape
) {
  const key = `${store}\0${Object.entries(shape)
    .map(([t, cols]) => `${t}:${cols.join(",")}`)
    .sort()
    .join("|")}`;
  const seen = validatedShapes.get(db);
  if (seen?.has(key) === true) {
    return;
  }
  const tables = new Map(
    db
      .query<{ name: string }, []>(
        "select name from sqlite_master where type in ('table', 'view')"
      )
      .all()
      .map((r) => [r.name.toLowerCase(), r.name])
  );
  for (const [table, cols] of Object.entries(shape)) {
    const actual = tables.get(table.toLowerCase());
    if (typeof actual !== "string" || actual === "") {
      throw new StoreShapeError(store, `missing table ${table}`);
    }
    if (cols.length === 0) {
      continue;
    }
    const existing = new Set(
      db
        .query<{ name: string }, []>(
          `pragma table_info("${actual.replaceAll('"', '""')}")`
        )
        .all()
        .map((c) => c.name.toLowerCase())
    );
    const missing = cols.filter((c) => !existing.has(c.toLowerCase()));
    if (missing.length > 0) {
      throw new StoreShapeError(
        store,
        `table ${table} missing column(s): ${missing.join(", ")}`
      );
    }
  }
  const next = seen ?? new Set<string>();
  next.add(key);
  validatedShapes.set(db, next);
}

/** Opens an external OS or app SQLite store read-only and asserts its required tables and columns before any query runs. */
export function openNativeStore(
  path: string,
  store: string,
  shape: StoreShape
): Database {
  const db = openReadOnly(path);
  try {
    assertSqliteShape(db, store, shape);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Kept read-only connection (`readOnlyKept`) to an external SQLite store, asserting `shape` once per open connection. */
export function readOnlyNativeKept(
  path: string,
  store: string,
  shape: StoreShape
): Database | undefined {
  const db = readOnlyKept(path);
  if (db) {
    assertSqliteShape(db, store, shape);
  }
  return db;
}

const madeEmpty = new WeakMap<Database, Set<string>>();
const CREATE_TABLE = /create table if not exists (\w+)/;

function withMissingTablesEmpty(db: Database, schema: string) {
  const isTable = db.query<unknown, [string]>(
    "select 1 from sqlite_master where type = 'table' and name = ?"
  );
  for (const statement of schema.split(";")) {
    const name = CREATE_TABLE.exec(statement)?.[1];
    if (typeof name === "string" && name !== "") {
      const existing = isTable.get(name);
      if (existing === null || existing === undefined) {
        db.run(statement.replace("create table", "create temp table"));
      }
    }
  }
}

/**
 * `read` over the SQLite file at `file` (kept open, `readOnlyKept`), read-only and in one transaction (one consistent
 * read, ended before it returns: no read is left open to pin the WAL); `none` when absent. With `schema` (`create table
 * if not exists …` statements), each of its tables the file lacks (a stale export-only archive, a removed bridge's)
 * reads as empty: an empty temp table of its shape, made once per connection, before the transaction. A real table
 * made later opens the file again (`readOnlyKept`), so it is read.
 */
export function withReadOnlyDb<T>(
  file: string,
  read: (db: Database) => T,
  none: T,
  schema?: string,
  native?: { shape: StoreShape; store: string }
): T {
  const db = readOnlyKept(file);
  if (!db) {
    return none;
  }
  if (native) {
    assertSqliteShape(db, native.store, native.shape);
  }
  if (typeof schema === "string" && schema !== "") {
    const made = madeEmpty.get(db) ?? new Set();
    if (!made.has(schema)) {
      withMissingTablesEmpty(db, schema);
      madeEmpty.set(db, made.add(schema));
    }
  }
  return db.transaction(() => read(db))();
}

interface KeptStore {
  birthtimeMs: number;
  db: Database;
  ino: number;
  schema: number;
  /** Which open this is, counted per process: a store's `data_version` is its connection's alone. */
  seq: number;
}
const KEPT_OPEN_MAX = 32;
const keptOpen = new BoundedCache<string, KeptStore>(KEPT_OPEN_MAX, (k) => {
  try {
    k.db.close();
  } catch {
    // Already closed.
  }
});
let opens = 0;
const PROCESS_STAMP = randomUUID();

const schemaVersionOf = (db: Database) =>
  db.query<{ schema_version: number }, []>("pragma schema_version").get()
    ?.schema_version ?? 0;

/**
 * The kept connection to `path`, opened again when the file was replaced or its tables changed; none when it is gone,
 * or macOS guards it and Full Disk Access is off (`hasFullDiskAccessFor`: asked first, its stat alone would throw).
 */
function keptStoreOf(path: string) {
  const s = hasFullDiskAccessFor(path)
    ? statSync(path, { throwIfNoEntry: false })
    : undefined;
  const kept = keptOpen.get(path);
  if (
    kept &&
    s &&
    kept.ino === s.ino &&
    kept.birthtimeMs === s.birthtimeMs &&
    kept.schema === schemaVersionOf(kept.db)
  ) {
    return kept;
  }
  keptOpen.delete(path);
  if (!s) {
    return undefined;
  }
  const db = openReadOnly(path);
  opens += 1;
  const next = {
    birthtimeMs: s.birthtimeMs,
    db,
    ino: s.ino,
    schema: schemaVersionOf(db),
    seq: opens,
  };
  keptOpen.set(path, next, 2 * 1024 * 1024);
  return next;
}

/**
 * `openReadOnly`, kept open for the process: a store read per request or per chat row (a source's, a bridge's, the
 * homeserver's), where opening it and preparing its statements again each time costs far more than the read. Each
 * statement still reads the newest commit (WAL); a file replaced at the same path, or a table made or changed in it
 * (`schema_version`: a temp table of `withReadOnlyDb` never hides a real one made later), is opened again. None when
 * the file is gone.
 */
export const readOnlyKept = (path: string) => keptStoreOf(path)?.db;

/**
 * What a kept store holds now, as a stamp: it moves when any other connection commits to it (`data_version`) or the
 * file is opened again; "" when it is gone. A fresh process never matches a persisted stamp from an old connection.
 */
export function readStoreStamp(path: string) {
  const kept = keptStoreOf(path);
  const version = kept?.db
    .query<{ data_version: number }, []>("pragma data_version")
    .get()?.data_version;
  return kept ? `${PROCESS_STAMP}:${kept.seq}:${version}` : "";
}

/**
 * `openReadOnly`, or for a WAL-mode file with no WAL beside it (a copy made by hand, say), which SQLite cannot open
 * read-only without creating its index: the file as it is (`immutable`), all its content being in it.
 */
function openToCopy(path: string): Database {
  try {
    return openReadOnly(path);
  } catch (error) {
    if (errorCodeOf(error) !== "SQLITE_CANTOPEN" || existsSync(`${path}-wal`)) {
      throw error;
    }
    return new Database(
      `${pathToFileURL(path).href}?immutable=1`,
      constants.SQLITE_OPEN_READONLY + constants.SQLITE_OPEN_URI
    );
  }
}

/**
 * One SQLite file copied whole while it is written to (`VACUUM INTO`: one consistent read, the path a bound value), as a
 * file of its own (a rollback journal, no WAL beside it): it opens anywhere, read-only too, and restores as one file.
 */
export function copyDb(from: string, to: string) {
  const source = openToCopy(from);
  try {
    source.run("VACUUM INTO ?", [to]);
  } finally {
    source.close();
  }
}

/**
 * One consistent pre-migration snapshot of a SQLite store, beside it (`VACUUM INTO`), published atomically under
 * `<prefix><iso>.sqlite` and reused across retries so an interrupted step never duplicates backups.
 */
export function backUpDb(path: string, prefix: string) {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const done = readdirSync(dir).find(
    (f) => f.startsWith(prefix) && f.endsWith(".sqlite")
  );
  if (typeof done === "string" && done !== "") {
    return join(dir, done);
  }
  const partial = join(dir, `${prefix}partial`);
  const to = join(
    dir,
    `${prefix}${clock().toISOString().replaceAll(":", "-")}.sqlite`
  );
  rmSync(partial, { force: true });
  try {
    copyDb(path, partial);
    renameSync(partial, to);
  } catch (error) {
    // A full disk: what was copied gives its room back.
    rmSync(partial, { force: true });
    throw error;
  }
  return to;
}
