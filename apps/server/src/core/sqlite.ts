import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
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

const keptOpen = new Map<string, { db: Database; ino: number }>();

/**
 * `openReadOnly`, kept open for the process: another app's store read per chat row (a bridge's, the homeserver's), where
 * opening it and preparing its statements again each time costs far more than the read. Each statement still reads the
 * newest commit (WAL); a file replaced at the same path is opened again. None when the file is gone.
 */
export function readOnlyKept(path: string) {
  const ino = statSync(path, { throwIfNoEntry: false })?.ino;
  const kept = keptOpen.get(path);
  if (kept && kept.ino === ino) {
    return kept.db;
  }
  kept?.db.close();
  keptOpen.delete(path);
  if (ino === undefined) {
    return;
  }
  const db = openReadOnly(path);
  keptOpen.set(path, { db, ino });
  return db;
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
 * One consistent pre-migration snapshot of a SQLite store in `dir` (`VACUUM INTO`), published atomically under
 * `<prefix><iso>.sqlite` and reused across retries so an interrupted step never duplicates backups.
 */
export function backUpDb(path: string, prefix: string, dir = dirname(path)) {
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
