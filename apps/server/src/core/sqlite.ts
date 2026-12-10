import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { BoundedCache } from "./cached";
import { clock } from "./clock";

/**
 * A SQLite store opened to write, in WAL mode. The wait comes first: a reader rebuilding the WAL index just after
 * the last connection closed otherwise makes the next statement fail at once with "database is locked".
 */
export function openWritable(
  path: string,
  busyMs = 5000,
  options?: ConstructorParameters<typeof Database>[1]
) {
  const db = new Database(path, options);
  db.run(`pragma busy_timeout = ${busyMs}`);
  db.run("pragma journal_mode = wal");
  return db;
}

/**
 * A SQLite store opened to read, never to write: an app's store, Life's archive or its search index, which their
 * writers update meanwhile. It waits up to 5 s for a writer instead of failing at once with "database is locked",
 * which readers running side by side (the bench's runs, the night beside the archive) otherwise hit.
 */
export function openReadOnly(path: string) {
  const db = new Database(path, { readonly: true });
  db.run("pragma busy_timeout = 5000");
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
  if (seen?.has(key)) {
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
    if (!actual) {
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
    if (name && !isTable.get(name)) {
      db.run(statement.replace("create table", "create temp table"));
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
  if (schema) {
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

const schemaVersionOf = (db: Database) =>
  db.query<{ schema_version: number }, []>("pragma schema_version").get()
    ?.schema_version ?? 0;

/** The kept connection to `path`, opened again when the file was replaced or its tables changed; none when it is gone. */
function keptStoreOf(path: string) {
  const s = statSync(path, { throwIfNoEntry: false });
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
  kept?.db.close();
  keptOpen.delete(path);
  if (!s) {
    return;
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
  keptOpen.set(path, next);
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
 * file is opened again; "" when it is gone. The one stamp of a value read from SQLite stores (`keptOver`).
 */
export function readStoreStamp(path: string) {
  const kept = keptStoreOf(path);
  const version = kept?.db
    .query<{ data_version: number }, []>("pragma data_version")
    .get()?.data_version;
  return kept ? `${kept.seq}:${version}` : "";
}

/**
 * One SQLite file copied whole while it is written to (`VACUUM INTO`: one consistent read, the path a bound value), as a
 * file of its own (a rollback journal, no WAL beside it): it opens anywhere, read-only too, and restores as one file.
 */
export function copyDb(from: string, to: string) {
  const source = openReadOnly(from);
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
  if (done) {
    return join(dir, done);
  }
  const partial = join(dir, `${prefix}partial`);
  const to = join(
    dir,
    `${prefix}${clock().toISOString().replaceAll(":", "-")}.sqlite`
  );
  rmSync(partial, { force: true });
  copyDb(path, partial);
  renameSync(partial, to);
  return to;
}

const REBUILD_SQLITE =
  /SQLITE_NOTADB|SQLITE_CORRUPT|SQLITE_IOERR_SHORT_READ|not a database|malformed|no such (table|column)|has no column named/i;
const isRebuildableSqliteError = (e: unknown) => {
  const { code = "", message = "" } = (e ?? {}) as {
    code?: string;
    message?: string;
  };
  return REBUILD_SQLITE.test(code) || REBUILD_SQLITE.test(message);
};

/**
 * Opens a rebuildable incremental SQLite store in WAL mode at `version` (`PRAGMA user_version`): any version mismatch
 * drops and recreates all user tables in one `BEGIN IMMEDIATE` transaction; a corrupt or unreadable file is deleted
 * (`""`, `-wal`, `-shm`) under its sibling `.lock` and rebuilt cleanly.
 */
export function openIncrementalStore(
  path: string,
  version: number,
  schema: string,
  busyMs = 10_000,
  withLock: <T>(run: () => T) => T = (run) => run()
): { db: Database; rebuilt: boolean } {
  mkdirSync(dirname(path), { recursive: true });
  // If the main DB file was deleted without its WAL sidecars, clear orphaned sidecars before opening.
  if (!existsSync(path)) {
    rmSync(`${path}-wal`, { force: true });
    rmSync(`${path}-shm`, { force: true });
  }
  const versionOf = (db: Database) =>
    db.query<{ user_version: number }, []>("pragma user_version").get()
      ?.user_version ?? 0;
  const init = (): { db: Database; rebuilt: boolean } => {
    const db = openWritable(path, busyMs);
    try {
      db.run("pragma synchronous = normal");
      if (versionOf(db) === version) {
        return { db, rebuilt: false };
      }
      const rebuilt = db
        .transaction(() => {
          if (versionOf(db) === version) {
            return false;
          }
          const tables = db
            .query<[string], []>(
              "select name from pragma_table_list where schema = 'main' and type in ('table', 'virtual') and name not like 'sqlite_%'"
            )
            .values();
          if (tables.length > 0) {
            db.run(
              tables.map(([t]) => `drop table if exists "${t}";`).join("")
            );
          }
          db.run(schema);
          db.run(`pragma user_version = ${version}`);
          return true;
        })
        .immediate();
      return { db, rebuilt };
    } catch (e) {
      try {
        db.close();
      } catch {
        // Ignore close failure on corrupt handle.
      }
      throw e;
    }
  };
  try {
    return init();
  } catch (e) {
    if (!isRebuildableSqliteError(e)) {
      throw e;
    }
    return withLock(() => {
      keptOpen.get(path)?.db.close();
      keptOpen.delete(path);
      rmSync(path, { force: true });
      rmSync(`${path}-wal`, { force: true });
      rmSync(`${path}-shm`, { force: true });
      return init();
    });
  }
}
