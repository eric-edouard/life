import type { Database } from "bun:sqlite";
import { closeSync, mkdirSync, openSync, readSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { readFileStamp } from "../../core/files";
import { digest } from "../../core/hash";
import { openWritable } from "../../core/sqlite";
import { MatterEvent, type MatterNow } from "../../records/matter-event";
import { type Deletions, isCut, refKeyOf } from "../deletions";
import { deletionsNow, MATTER_LOG, OUT } from "../memory-files";
import {
  emptyMatterFold,
  eventRefsOf,
  foldMatterEvents,
  isClosingMatter,
  isEventDeleted,
  isOpenMatter,
  type MatterFold,
  readMatterLog,
  recordInstantsNow,
} from "./matter-events";

// The matter index (#2443, A2; #2881, PR 2): one rebuildable derived SQLite store (`derived/memory/matter-index.sqlite`,
// WAL) holding the log's folded state, so every read (open matters, due watches, by-id including closed, by-key, merge
// map, accepted event ids and revision) reads indexed rows and folds only the lines appended since, never the whole log.
// Grow and full rebuild each run in one `BEGIN IMMEDIATE` transaction, re-reading `meta` inside it so concurrent
// processes never interleave. `log_refs` tracks every ref cited by the log so unrelated deletions never force a rebuild.

export const MATTER_INDEX = join(OUT, "matter-index.sqlite");

/** Bump on any change to the index schema or to the fold it caches (`foldMatterEvents`, `isEventDeleted`). */
// 2: `MatterNow` holds its reading, its sources and his hold's instant (#2443, E2b-1). 3: a closure's instruction is no
// record a deletion takes (`citedOf`). 4: the fold reads records' own instants (`recordInstantsNow`), so a re-tick ends a
// step past his Undo (#2751). 5: one derived SQLite store (`matter-index.sqlite`) holding closed matters, holds,
// accepted event ids, and `log_refs` for matter-scoped deletions (#2881, PR 2).
const INDEX_VERSION = 5;

const SCHEMA = `
create table if not exists meta (
  singleton integer primary key check (singleton = 1),
  version integer not null,
  end_offset integer not null,
  log_ino integer not null,
  log_birthtime_ms real not null,
  deletions text not null
);
create table if not exists matters (
  id text primary key,
  status text not null,
  merged_into text,
  primary_ref text not null,
  matter_json text not null,
  holds_json text not null,
  accepted_json text not null,
  revision integer not null
);
create index if not exists matters_by_status on matters (status);
create index if not exists matters_by_primary_ref on matters (primary_ref, status);
create table if not exists log_refs (
  ref text primary key
) without rowid;
`;

const EMPTY_DELETIONS_STAMP = digest("sha256", "[[],[]]", 16);
const RECOVERABLE_SQLITE =
  /SQLITE_NOTADB|SQLITE_CORRUPT|not a database|malformed|no such (table|column)|has no column named/i;
const BUSY_SQLITE = /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i;
const DEFAULT_BUSY_MS = 10_000;
let removedLegacyJson = false;

type MatterRowStatus = "open" | "closing" | "closed" | "merged";

interface MetaRow {
  deletions: string;
  end_offset: number;
  log_birthtime_ms: number;
  log_ino: number;
  version: number;
}

interface LogStamp {
  birthtimeMs: number;
  ino: number;
  size: number;
}

const statusOf = (m: MatterNow): MatterRowStatus => {
  if (m.mergedInto) {
    return "merged";
  }
  if (isOpenMatter(m)) {
    return "open";
  }
  if (isClosingMatter(m)) {
    return "closing";
  }
  return "closed";
};

const matchesSqlite = (pattern: RegExp, e: unknown) => {
  const err = e as { code?: string; message?: string } | null;
  return pattern.test(err?.code ?? "") || pattern.test(err?.message ?? "");
};

const isRecoverableSqlite = (e: unknown) =>
  matchesSqlite(RECOVERABLE_SQLITE, e);

const isBusySqlite = (e: unknown) => matchesSqlite(BUSY_SQLITE, e);

const rollbackQuietly = (db: Database) => {
  try {
    db.run("rollback");
  } catch {
    // Already rolled back by SQLite.
  }
};

function inReadTx<T>(db: Database, fn: () => T): T {
  db.run("begin deferred");
  try {
    const out = fn();
    db.run("commit");
    return out;
  } catch (e) {
    rollbackQuietly(db);
    throw e;
  }
}

const removeDbFiles = (path: string) => {
  rmSync(path, { force: true });
  rmSync(`${path}-wal`, { force: true });
  rmSync(`${path}-shm`, { force: true });
};

/** Drops and recreates the tables when `PRAGMA user_version` differs from `INDEX_VERSION`, inside `BEGIN IMMEDIATE`. */
function ensureSchema(db: Database) {
  const versionOf = () =>
    db.query<{ user_version: number }, []>("pragma user_version").get()
      ?.user_version ?? 0;
  if (versionOf() === INDEX_VERSION) {
    return;
  }
  db.run("begin immediate");
  try {
    if (versionOf() !== INDEX_VERSION) {
      db.run("drop table if exists matters");
      db.run("drop table if exists log_refs");
      db.run("drop table if exists meta");
      db.run(SCHEMA);
      db.run(`pragma user_version = ${INDEX_VERSION}`);
    }
    db.run("commit");
  } catch (e) {
    rollbackQuietly(db);
    throw e;
  }
}

/** Opens `path` in WAL mode with schema ensured (`PRAGMA user_version = INDEX_VERSION`). */
function openIndex(path: string, busyMs: number): Database {
  mkdirSync(dirname(path), { recursive: true });
  if (path === MATTER_INDEX && !removedLegacyJson) {
    removedLegacyJson = true;
    rmSync(join(OUT, "matter-index.json"), { force: true });
  }
  const db = openWritable(path, busyMs);
  try {
    db.run("pragma synchronous = normal");
    ensureSchema(db);
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

const readMeta = (db: Database): MetaRow | undefined =>
  db
    .query<MetaRow, []>(
      "select version, end_offset, log_ino, log_birthtime_ms, deletions from meta where singleton = 1"
    )
    .get() ?? undefined;

const isMetaMatching = (
  meta: MetaRow | undefined,
  log: LogStamp,
  deletions: string
): meta is MetaRow =>
  meta !== undefined &&
  meta.version === INDEX_VERSION &&
  meta.deletions === deletions &&
  meta.log_ino === log.ino &&
  meta.log_birthtime_ms === log.birthtimeMs &&
  meta.end_offset <= log.size;

/**
 * Digest of only the deleted and cut refs in `d` that touch `log_refs`, so unrelated deletions (observations, chat
 * messages not cited by any matter, instructions) never force a rebuild.
 */
function deletionsStampFor(db: Database, d: Deletions): string {
  if (d.refs.size === 0 && d.cuts.size === 0) {
    return EMPTY_DELETIONS_STAMP;
  }
  const hasRef = db.query<{ one: number }, [string]>(
    "select 1 as one from log_refs where ref = ?"
  );
  const inLog = (r: string) => hasRef.get(refKeyOf(r)) !== null;
  const gone = [...d.refs].filter(inLog).sort();
  const cut = [...d.cuts.keys()].filter((r) => isCut(r, d) && inLog(r)).sort();
  if (gone.length === 0 && cut.length === 0) {
    return EMPTY_DELETIONS_STAMP;
  }
  return digest("sha256", JSON.stringify([gone, cut]), 16);
}

/** The complete lines of `file` from byte `from` to `size`: parsed, and the byte just past the last newline. */
function readNewEvents(file: string, from: number, size: number) {
  const fd = openSync(file, "r");
  try {
    const bytes = Buffer.alloc(size - from);
    let n = 0;
    while (n < bytes.length) {
      const got = readSync(fd, bytes, n, bytes.length - n, from + n);
      if (got === 0) {
        break;
      }
      n += got;
    }
    const last = bytes.subarray(0, n).lastIndexOf(10);
    const lines = bytes
      .subarray(0, last + 1)
      .toString("utf8")
      .split("\n");
    return {
      end: from + last + 1,
      events: lines
        .filter(Boolean)
        .map((l) => MatterEvent.parse(JSON.parse(l))),
    };
  } finally {
    closeSync(fd);
  }
}

/** Groups `holds` (`<matter id> <field>`) by matter id. */
function holdsByMatterOf(holds: MatterFold["holds"]) {
  const byMatter = new Map<string, [string, MatterEvent][]>();
  for (const entry of holds) {
    const id = entry[0].slice(0, entry[0].indexOf(" "));
    const list = byMatter.get(id);
    if (list) {
      list.push(entry);
    } else {
      byMatter.set(id, [entry]);
    }
  }
  return byMatter;
}

/** Writes every matter in `fold.byId` into `matters` inside the caller's open transaction. */
function upsertFoldMatters(db: Database, fold: MatterFold) {
  const holdsByMatter = holdsByMatterOf(fold.holds);
  const upsert = db.query<
    void,
    [string, string, string | null, string, string, string, string, number]
  >(
    `insert or replace into matters
      (id, status, merged_into, primary_ref, matter_json, holds_json, accepted_json, revision)
     values (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const m of fold.byId.values()) {
    const accepted = fold.accepted.get(m.id) ?? [];
    upsert.run(
      m.id,
      statusOf(m),
      m.mergedInto ?? null,
      m.primary.ref,
      JSON.stringify(m),
      JSON.stringify(holdsByMatter.get(m.id) ?? []),
      JSON.stringify(accepted),
      accepted.length
    );
  }
}

/** Records every ref cited by `events` (normalized with `refKeyOf`) into `log_refs`. */
function recordLogRefs(db: Database, events: readonly MatterEvent[]) {
  const seen = new Set<string>();
  const insert = db.query<void, [string]>(
    "insert or ignore into log_refs (ref) values (?)"
  );
  for (const e of events) {
    for (const r of eventRefsOf(e)) {
      const key = refKeyOf(r);
      if (!seen.has(key)) {
        seen.add(key);
        insert.run(key);
      }
    }
  }
}

/** Writes the single `meta` row inside the caller's open transaction. */
function writeMeta(
  db: Database,
  log: LogStamp,
  end: number,
  deletions: string
) {
  db.query<void, [number, number, number, number, string]>(
    `insert or replace into meta
      (singleton, version, end_offset, log_ino, log_birthtime_ms, deletions)
     values (1, ?, ?, ?, ?, ?)`
  ).run(INDEX_VERSION, end, log.ino, log.birthtimeMs, deletions);
}

/** Deletes all rows and rebuilds the entire index from `file` inside the caller's `BEGIN IMMEDIATE` transaction. */
function rebuildInTx(db: Database, file: string, log: LogStamp, d: Deletions) {
  db.run("delete from matters");
  db.run("delete from log_refs");
  db.run("delete from meta");
  const { end, events } = readNewEvents(file, 0, log.size);
  recordLogRefs(db, events);
  const fold = foldMatterEvents(
    emptyMatterFold(),
    events.filter((e) => !isEventDeleted(e, d)),
    recordInstantsNow()
  );
  upsertFoldMatters(db, fold);
  writeMeta(db, log, end, deletionsStampFor(db, d));
}

/**
 * Folds only the lines appended past `meta.end_offset` inside the caller's `BEGIN IMMEDIATE` transaction, loading only
 * the matters touched by those lines. Returns false if a kept non-`opened` event names a matter absent from the index
 * (or a row is corrupt / already contains a new event id), signaling the caller to run `rebuildInTx` in the same
 * transaction.
 */
function growInTx(
  db: Database,
  meta: MetaRow,
  file: string,
  log: LogStamp,
  d: Deletions
): boolean {
  const { end, events } = readNewEvents(file, meta.end_offset, log.size);
  if (end === meta.end_offset) {
    return true;
  }
  recordLogRefs(db, events);
  const kept = events.filter((e) => !isEventDeleted(e, d));
  const newIdsByMatter = new Map<string, string[]>();
  for (const e of kept) {
    const list = newIdsByMatter.get(e.matterId);
    if (list) {
      list.push(e.id);
    } else {
      newIdsByMatter.set(e.matterId, [e.id]);
    }
  }
  const fold = emptyMatterFold();
  const selectRow = db.query<
    { accepted_json: string; holds_json: string; matter_json: string },
    [string]
  >("select matter_json, holds_json, accepted_json from matters where id = ?");
  for (const [id, newIds] of newIdsByMatter) {
    const row = selectRow.get(id);
    if (!row) {
      continue;
    }
    let matter: MatterNow;
    let holds: [string, MatterEvent][];
    let accepted: string[];
    try {
      matter = JSON.parse(row.matter_json) as MatterNow;
      holds = JSON.parse(row.holds_json) as [string, MatterEvent][];
      accepted = JSON.parse(row.accepted_json) as string[];
    } catch {
      return false;
    }
    const seen = new Set(accepted);
    if (newIds.some((eventId) => seen.has(eventId))) {
      return false;
    }
    fold.byId.set(id, matter);
    fold.accepted.set(id, accepted);
    for (const [k, v] of holds) {
      fold.holds.set(k, v);
    }
  }
  const known = new Set(fold.byId.keys());
  for (const e of kept) {
    if (e.kind === "opened") {
      known.add(e.matterId);
    } else if (!known.has(e.matterId)) {
      return false;
    }
  }
  foldMatterEvents(fold, kept, recordInstantsNow());
  upsertFoldMatters(db, fold);
  writeMeta(db, log, end, deletionsStampFor(db, d));
  return true;
}

const foldLog = (d: Deletions, file: string): MatterFold =>
  foldMatterEvents(
    emptyMatterFold(),
    readMatterLog(file).filter((e) => !isEventDeleted(e, d)),
    recordInstantsNow()
  );

const byOpenedThenId = (a: MatterNow, b: MatterNow) =>
  (a.openedAt ?? "").localeCompare(b.openedAt ?? "") ||
  a.id.localeCompare(b.id);

/** Checks `meta`, deletions stamp, and runs `read(db)` in one deferred read transaction (one WAL snapshot). */
function tryWarmRead<T>(
  db: Database,
  d: Deletions,
  log: LogStamp,
  read: (db: Database) => T
): { hit: true; value: T } | { hit: false } {
  return inReadTx(db, () => {
    const meta = readMeta(db);
    const deletions = deletionsStampFor(db, d);
    if (isMetaMatching(meta, log, deletions) && meta.end_offset === log.size) {
      return { hit: true as const, value: read(db) };
    }
    return { hit: false as const };
  });
}

/** Grows or rebuilds inside one `BEGIN IMMEDIATE` transaction and runs `read(db)` before committing. */
function syncAndReadInWriteTx<T>(
  db: Database,
  d: Deletions,
  file: string,
  read: (db: Database) => T
): T | undefined {
  db.run("begin immediate");
  try {
    const currentLog = readFileStamp(file);
    if (!currentLog) {
      db.run("rollback");
      return undefined;
    }
    const currentMeta = readMeta(db);
    const currentDeletions = deletionsStampFor(db, d);
    const current = isMetaMatching(currentMeta, currentLog, currentDeletions);
    if (!(current && currentMeta.end_offset === currentLog.size)) {
      const grew = current && growInTx(db, currentMeta, file, currentLog, d);
      if (!grew) {
        rebuildInTx(db, file, currentLog, d);
      }
    }
    const value = read(db);
    db.run("commit");
    return value;
  } catch (e) {
    rollbackQuietly(db);
    throw e;
  }
}

/** Answers a busy read from committed rows if `meta` is current, else from a full log fold. */
function busyFallback<T>(
  db: Database | undefined,
  d: Deletions,
  file: string,
  read: (db: Database) => T,
  fallback: (fold: MatterFold) => T
): T | undefined {
  const currentLog = readFileStamp(file);
  if (!currentLog) {
    return undefined;
  }
  if (db) {
    try {
      const committed = tryWarmRead(db, d, currentLog, read);
      if (committed.hit) {
        return committed.value;
      }
    } catch {
      // Fall through to the full fold.
    }
  }
  return fallback(foldLog(d, file));
}

/**
 * Ensures the SQLite index at `index` matches `file` and `d`, then runs `read(db)` and closes `db`.
 * Warm reads take one deferred snapshot; grows and rebuilds run inside one `BEGIN IMMEDIATE` transaction that reads
 * before committing. Any corrupt or schema error from any statement closes, removes the db files, and retries once.
 * `SQLITE_BUSY` past the timeout answers from committed rows when current, else from a full log fold.
 */
function syncAndRead<T>(
  d: Deletions,
  file: string,
  index: string,
  read: (db: Database) => T,
  fallback: (fold: MatterFold) => T,
  busyMs = DEFAULT_BUSY_MS
): T | undefined {
  const log = readFileStamp(file);
  if (!log) {
    return undefined;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let db: Database | undefined;
    try {
      db = openIndex(index, busyMs);
      const warm = tryWarmRead(db, d, log, read);
      return warm.hit ? warm.value : syncAndReadInWriteTx(db, d, file, read);
    } catch (e) {
      if (isBusySqlite(e)) {
        return busyFallback(db, d, file, read, fallback);
      }
      if (attempt === 0 && isRecoverableSqlite(e)) {
        db?.close();
        db = undefined;
        removeDbFiles(index);
        continue;
      }
      throw e;
    } finally {
      db?.close();
    }
  }
  return undefined;
}

/** The log's open and closing matters, through the matter index. Without a log, none. */
export const readOpenMattersIndexed = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX,
  busyMs = DEFAULT_BUSY_MS
): MatterNow[] =>
  syncAndRead(
    d,
    file,
    index,
    (db) =>
      db
        .query<{ matter_json: string }, []>(
          "select matter_json from matters where status in ('open', 'closing')"
        )
        .all()
        .map((r) => JSON.parse(r.matter_json) as MatterNow),
    (fold) =>
      [...fold.byId.values()].filter(
        (m) => isOpenMatter(m) || isClosingMatter(m)
      ),
    busyMs
  ) ?? [];

/** The open and closing matters whose watch's `until` passed at `now`: what the watch loop looks at. */
export const readDueWatchesIndexed = (
  now: Date,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX
) =>
  readOpenMattersIndexed(d, file, index).filter(
    (m) =>
      m.watch?.until !== undefined && Date.parse(m.watch.until) <= now.getTime()
  );

/** Matter `id` as the log reads it (open, closing, closed, or merged), read by primary key from the matter index. */
export function readMatterByIdIndexed(
  id: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX
): MatterNow | undefined {
  return syncAndRead(
    d,
    file,
    index,
    (db) => {
      const row = db
        .query<{ matter_json: string }, [string]>(
          "select matter_json from matters where id = ?"
        )
        .get(id);
      return row ? (JSON.parse(row.matter_json) as MatterNow) : undefined;
    },
    (fold) => fold.byId.get(id)
  );
}

/** The earliest open or closing matter whose `primary.ref` is `key`, from the matter index; undefined if none or closed. */
export function readMatterByKeyIndexed(
  key: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX
): MatterNow | undefined {
  return syncAndRead(
    d,
    file,
    index,
    (db) => {
      const matches = db
        .query<{ matter_json: string }, [string]>(
          "select matter_json from matters where primary_ref = ? and status in ('open', 'closing')"
        )
        .all(key)
        .map((r) => JSON.parse(r.matter_json) as MatterNow);
      return matches.sort(byOpenedThenId)[0];
    },
    (fold) =>
      [...fold.byId.values()]
        .filter(
          (m) =>
            m.primary.ref === key && (isOpenMatter(m) || isClosingMatter(m))
        )
        .sort(byOpenedThenId)[0]
  );
}

/**
 * Where each merged matter went, read from the matter index: returns a resolver that follows `mergedInto` chains (with
 * cycle guard) to the surviving matter id, or returns the id unchanged.
 */
export function readMergedInto(
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX
) {
  const rows =
    syncAndRead(
      d,
      file,
      index,
      (db) =>
        db
          .query<{ id: string; merged_into: string }, []>(
            "select id, merged_into from matters where status = 'merged' and merged_into is not null"
          )
          .all(),
      (fold) =>
        [...fold.byId.values()].flatMap((m) =>
          m.mergedInto ? [{ id: m.id, merged_into: m.mergedInto }] : []
        )
    ) ?? [];
  const merges = new Map(rows.map((r) => [r.id, r.merged_into]));
  function resolve(id: string): string;
  function resolve(id: undefined): undefined;
  function resolve(id: string | undefined): string | undefined;
  function resolve(id: string | undefined): string | undefined {
    let now = id;
    for (const seen = new Set([id]); now !== undefined && merges.has(now); ) {
      now = merges.get(now);
      if (seen.has(now)) {
        break;
      }
      seen.add(now);
    }
    return now;
  }
  return resolve;
}

/** Matter `id`'s accepted event ids (in log order) and current revision, read by primary key from the matter index. */
export function readMatterEventsIndexed(
  id: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX
): { eventIds: readonly string[]; revision: number } {
  return (
    syncAndRead(
      d,
      file,
      index,
      (db) => {
        const row = db
          .query<{ accepted_json: string; revision: number }, [string]>(
            "select accepted_json, revision from matters where id = ?"
          )
          .get(id);
        return row
          ? {
              eventIds: JSON.parse(row.accepted_json) as string[],
              revision: row.revision,
            }
          : { eventIds: [], revision: 0 };
      },
      (fold) => {
        const eventIds = fold.accepted.get(id) ?? [];
        return { eventIds, revision: eventIds.length };
      }
    ) ?? { eventIds: [], revision: 0 }
  );
}
