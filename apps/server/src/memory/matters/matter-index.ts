import type { Database } from "bun:sqlite";
import {
  accessSync,
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { parseLineAt, readFileStamp } from "../../core/files";
import { digest } from "../../core/hash";
import { SyncLockTimeout, withSyncLock } from "../../core/lock";
import { openWritable } from "../../core/sqlite";
import {
  MatterEvent,
  type MatterNow,
  sourcesOfMatter,
} from "../../records/matter-event";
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
// One disposable SQLite projection of the matter log for open, due, by-id, merge and extraction-window reads.
// Grow and full rebuild each run in one `BEGIN IMMEDIATE` transaction, re-reading `meta` inside it so concurrent
// processes never interleave. `log_refs` scopes deletion rebuilds to refs cited by the log.
export const MATTER_INDEX = join(OUT, "matter-index.sqlite");
const indexFileOf = (file: string) =>
  file === MATTER_LOG ? MATTER_INDEX : `${file}.sqlite`;
/** Bump on any change to the index schema or to the fold it caches (`foldMatterEvents`, `isEventDeleted`). */
// 2: `MatterNow` holds its reading, its sources and his hold's instant (#2443, E2b-1). 3: a closure's instruction is no
// record a deletion takes (`citedOf`). 4: the fold reads records' own instants (`recordInstantsNow`), so a re-tick ends a
// step past his Undo (#2751). 5: one derived SQLite store (`matter-index.sqlite`) holding closed matters, holds,
// accepted event ids, and `log_refs` for matter-scoped deletions (#2881, PR 2).
// 6: nullable latest source instant bounds extraction; redundant SQL revision removed.
// 7: retired owner `pin` events ignored at fold; `control` adds `dismissed`, `reject_close`, and `feedback` (#2905).
// 8: deletions match channel-qualified refs; a deleted rejection filters only that ref, preserving its pin.
const INDEX_VERSION = 8;
const SCHEMA = `
create table if not exists meta (
  singleton integer primary key check (singleton = 1),
  end_offset integer not null,
  log_ino integer not null,
  log_birthtime_ms real not null,
  deletions text not null
);
create table if not exists matters (
  id text primary key,
  position integer not null,
  status text not null,
  merged_into text,
  primary_ref text not null,
  latest_ref_at integer,
  matter_json text not null,
  holds_json text not null,
  accepted_json text not null
);
create index if not exists matters_by_status on matters (status, position);
create index if not exists matters_by_primary_ref on matters (primary_ref, status);
create index if not exists matters_by_latest_ref on matters (latest_ref_at) where latest_ref_at is not null;
create table if not exists log_refs (
  ref text primary key
) without rowid;
`;
const EMPTY_DELETIONS_STAMP = digest("sha256", "[[],[]]", 16);
const CORRUPT_SQLITE = /SQLITE_NOTADB|SQLITE_CORRUPT|not a database|malformed/i;
const SCHEMA_SQLITE = /no such (table|column)|has no column named/i;
const BUSY_SQLITE = /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i;
const CACHE_MISS = Symbol("cache-miss");
const VERSION_MISMATCH = Symbol("version-mismatch");
const DEFAULT_BUSY_MS = 10_000;
let removedLegacyJson = false;
type MatterRowStatus = "open" | "closing" | "closed" | "merged";
interface MetaRow {
  deletions: string;
  end_offset: number;
  log_birthtime_ms: number;
  log_ino: number;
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
const removeDbFiles = (path: string) => {
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${path}${suffix}`, { force: true });
  }
};
const versionOf = (db: Database) =>
  db.query<{ user_version: number }, []>("pragma user_version").get()
    ?.user_version ?? 0;

/**
 * Ensures the schema matches `INDEX_VERSION` inside `BEGIN IMMEDIATE`. Returns `false` if a newer build owns the file
 * (`user_version > INDEX_VERSION`), so older builds answer from a fold instead of dropping tables.
 */
function ensureSchema(db: Database, force = false): boolean {
  if (!force) {
    const v = versionOf(db);
    if (v === INDEX_VERSION) {
      return true;
    }
    if (v > INDEX_VERSION) {
      return false;
    }
  }
  return db
    .transaction(() => {
      const cur = versionOf(db);
      if (cur > INDEX_VERSION) {
        return false;
      }
      if (force || cur !== INDEX_VERSION) {
        db.run(
          "drop table if exists matters; drop table if exists log_refs; drop table if exists meta"
        );
        db.run(SCHEMA);
        db.run(`pragma user_version = ${INDEX_VERSION}`);
      }
      return true;
    })
    .immediate();
}

/** Opens `path` in WAL mode. */
function openIndex(path: string, busyMs: number): Database {
  mkdirSync(dirname(path), { recursive: true });
  // Remove main's legacy `matter-index.json` once per process; delete this removal in PR 15 (#2899).
  if (path === MATTER_INDEX && !removedLegacyJson) {
    removedLegacyJson = true;
    rmSync(join(OUT, "matter-index.json"), { force: true });
  }
  const db = openWritable(path, busyMs);
  try {
    db.run("pragma synchronous = normal");
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

const readMeta = (db: Database): MetaRow | undefined =>
  db
    .query<MetaRow, []>(
      "select end_offset, log_ino, log_birthtime_ms, deletions from meta where singleton = 1"
    )
    .get() ?? undefined;

const isMetaMatching = (
  meta: MetaRow | undefined,
  log: LogStamp,
  deletions: string
): meta is MetaRow =>
  meta !== undefined &&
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

/** The complete lines of `file` from byte `from` to `size`: parsed events with byte offsets, and the byte past the last newline. */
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
    const events: MatterEvent[] = [];
    const offsets = new Map<string, number>();
    for (let start = 0; start <= last; ) {
      const nl = bytes.indexOf(10, start);
      const line = bytes.subarray(start, nl).toString("utf8");
      if (line) {
        const event = parseLineAt(file, fd, from + start, line, MatterEvent);
        events.push(event);
        offsets.set(event.id, from + start);
      }
      start = nl + 1;
    }
    return { end: from + last + 1, events, offsets };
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

/** The newest record extraction can confirm, or null for a merged/dropped matter. */
const latestRefAtOf = (m: MatterNow): number | null =>
  m.mergedInto || m.closed?.ending === "dropped"
    ? null
    : Math.max(
        ...sourcesOfMatter(m).map((r) => Date.parse(r.at)),
        ...m.steps.flatMap((step) =>
          step.refs[0] ? [Date.parse(step.refs[0].at)] : []
        )
      );

/** Writes every matter in `fold.byId` into `matters` inside the caller's open transaction. */
function upsertFoldMatters(
  db: Database,
  fold: MatterFold,
  positions: ReadonlyMap<string, number>,
  offsets: ReadonlyMap<string, number>
) {
  const holdsByMatter = holdsByMatterOf(fold.holds);
  const upsert = db.query(
    `insert or replace into matters
      (id, position, status, merged_into, primary_ref, latest_ref_at, matter_json, holds_json, accepted_json)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const m of fold.byId.values()) {
    const accepted = fold.accepted.get(m.id) ?? [];
    upsert.run(
      m.id,
      positions.get(m.id) ?? offsets.get(accepted[0] ?? "") ?? 0,
      statusOf(m),
      m.mergedInto ?? null,
      m.primary.ref,
      latestRefAtOf(m),
      JSON.stringify(m),
      JSON.stringify(holdsByMatter.get(m.id) ?? []),
      JSON.stringify(accepted)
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
  db.query(
    `insert or replace into meta
      (singleton, end_offset, log_ino, log_birthtime_ms, deletions)
     values (1, ?, ?, ?, ?)`
  ).run(end, log.ino, log.birthtimeMs, deletions);
}

/** Deletes all rows and rebuilds the entire index from `file` inside the caller's `BEGIN IMMEDIATE` transaction. */
function rebuildInTx(db: Database, file: string, log: LogStamp, d: Deletions) {
  db.run("delete from matters; delete from log_refs; delete from meta");
  const { end, events, offsets } = readNewEvents(file, 0, log.size);
  recordLogRefs(db, events);
  const fold = foldMatterEvents(
    emptyMatterFold(),
    events.filter((e) => !isEventDeleted(e, d)),
    recordInstantsNow(),
    d
  );
  upsertFoldMatters(db, fold, new Map(), offsets);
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
  const { end, events, offsets } = readNewEvents(
    file,
    meta.end_offset,
    log.size
  );
  if (end === meta.end_offset) {
    return true;
  }
  recordLogRefs(db, events);
  const kept = events.filter((e) => !isEventDeleted(e, d));
  const newEventIds = new Set(kept.map((e) => e.id));
  const fold = emptyMatterFold();
  const positions = new Map<string, number>();
  const selectRow = db.query<
    {
      accepted_json: string;
      holds_json: string;
      matter_json: string;
      position: number;
    },
    [string]
  >(
    "select position, matter_json, holds_json, accepted_json from matters where id = ?"
  );
  for (const id of new Set(kept.map((e) => e.matterId))) {
    const row = selectRow.get(id);
    if (!row) {
      continue;
    }
    try {
      const accepted = JSON.parse(row.accepted_json) as string[];
      if (accepted.some((eventId) => newEventIds.has(eventId))) {
        return false;
      }
      positions.set(id, row.position);
      fold.byId.set(id, JSON.parse(row.matter_json) as MatterNow);
      fold.accepted.set(id, accepted);
      for (const [k, v] of JSON.parse(row.holds_json) as [
        string,
        MatterEvent,
      ][]) {
        fold.holds.set(k, v);
      }
    } catch {
      return false;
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
  foldMatterEvents(fold, kept, recordInstantsNow(), d);
  upsertFoldMatters(db, fold, positions, offsets);
  writeMeta(db, log, end, deletionsStampFor(db, d));
  return true;
}

const foldLog = (d: Deletions, file: string): MatterFold =>
  foldMatterEvents(
    emptyMatterFold(),
    readMatterLog(file).filter((e) => !isEventDeleted(e, d)),
    recordInstantsNow(),
    d
  );

const byOpenedThenId = (a: MatterNow, b: MatterNow) =>
  (a.openedAt ?? "").localeCompare(b.openedAt ?? "") ||
  a.id.localeCompare(b.id);

/** A readable, nonempty log's stamp; null means the log cannot establish which matters exist. */
function readLogStamp(file: string) {
  try {
    accessSync(file, constants.R_OK);
    const log = readFileStamp(file);
    return log && log.size > 0 ? log : null;
  } catch {
    return null;
  }
}

const fallbackRead = <T>(
  d: Deletions,
  file: string,
  fallback: (fold: MatterFold) => T
): T | null => {
  if (!readLogStamp(file)) {
    return null;
  }
  const fold = foldLog(d, file);
  return fold.byId.size > 0 && readLogStamp(file) ? fallback(fold) : null;
};

/** Checks `user_version`, `meta`, deletions stamp, and runs `read(db)` in one deferred read transaction (one WAL snapshot). */
const tryWarmRead = <T>(
  db: Database,
  d: Deletions,
  log: LogStamp,
  read: (db: Database) => T
): T | typeof CACHE_MISS =>
  db
    .transaction(() => {
      if (versionOf(db) !== INDEX_VERSION) {
        return CACHE_MISS;
      }
      const meta = readMeta(db);
      const deletions = deletionsStampFor(db, d);
      return isMetaMatching(meta, log, deletions) &&
        meta.end_offset === log.size
        ? read(db)
        : CACHE_MISS;
    })
    .deferred();

/** Grows or rebuilds inside one `BEGIN IMMEDIATE` transaction and runs `read(db)` before committing. */
function syncAndReadInWriteTx<T>(
  db: Database,
  d: Deletions,
  file: string,
  read: (db: Database) => T
): T | typeof VERSION_MISMATCH | null {
  return db
    .transaction(() => {
      if (versionOf(db) !== INDEX_VERSION) {
        return VERSION_MISMATCH;
      }
      const currentLog = readLogStamp(file);
      if (!currentLog) {
        return null;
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
      return read(db);
    })
    .immediate();
}

function readFromIndex<T>(
  db: Database,
  d: Deletions,
  file: string,
  log: LogStamp,
  forceSchema: boolean,
  read: (db: Database) => T
): T | typeof VERSION_MISMATCH | null {
  if (!ensureSchema(db, forceSchema)) {
    return VERSION_MISMATCH;
  }
  const warm = tryWarmRead(db, d, log, read);
  return warm === CACHE_MISS ? syncAndReadInWriteTx(db, d, file, read) : warm;
}

/** Opens, reads and repairs the index while the caller holds its sibling lock. */
function readIndexWithRecovery<T>(
  d: Deletions,
  file: string,
  index: string,
  log: LogStamp,
  read: (db: Database) => T,
  fallback: (fold: MatterFold) => T,
  busyMs: number
): T | null {
  let forceSchema = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let db: Database | undefined;
    try {
      db = openIndex(index, busyMs);
      const out = readFromIndex(db, d, file, log, forceSchema, (current) =>
        current.query("select 1 from matters limit 1").get()
          ? read(current)
          : null
      );
      if (out === VERSION_MISMATCH) {
        return fallbackRead(d, file, fallback);
      }
      return readLogStamp(file) ? out : null;
    } catch (e) {
      if (attempt === 0 && matchesSqlite(SCHEMA_SQLITE, e)) {
        forceSchema = true;
        continue;
      }
      if (attempt === 0 && matchesSqlite(CORRUPT_SQLITE, e)) {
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
  return null;
}

/**
 * Reads and recovers under one cross-process lock, held until every connection closes.
 * Null means the log is unavailable/empty or the index has no matters; undefined means a lookup found no match.
 * Lock timeout, SQLite busy and a newer schema fall back to the log; corruption retries once under the same lock.
 */
function syncAndRead<T>(
  d: Deletions,
  file: string,
  index: string,
  read: (db: Database) => T,
  fallback: (fold: MatterFold) => T,
  busyMs = DEFAULT_BUSY_MS
): T | null {
  try {
    return withSyncLock(
      `${index}.lock`,
      () => {
        const currentLog = readLogStamp(file);
        if (!currentLog) {
          return null;
        }
        return readIndexWithRecovery(
          d,
          file,
          index,
          currentLog,
          read,
          fallback,
          busyMs
        );
      },
      10,
      busyMs
    );
  } catch (e) {
    if (matchesSqlite(BUSY_SQLITE, e) || e instanceof SyncLockTimeout) {
      return fallbackRead(d, file, fallback);
    }
    throw e;
  }
}

const readMattersWhere = (
  where: string,
  keep: (m: MatterNow) => boolean,
  d: Deletions,
  file: string,
  index: string,
  busyMs: number
): MatterNow[] =>
  syncAndRead(
    d,
    file,
    index,
    (db) =>
      db
        .query<{ matter_json: string }, []>(
          `select matter_json from matters where ${where} order by position`
        )
        .all()
        .map((r) => JSON.parse(r.matter_json) as MatterNow),
    (fold) => [...fold.byId.values()].filter(keep),
    busyMs
  ) ?? [];

/** The log's open and closing matters, through the matter index. Without a log, none. */
export const readOpenMattersIndexed = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file),
  busyMs = DEFAULT_BUSY_MS
): MatterNow[] =>
  readMattersWhere(
    "status in ('open', 'closing')",
    (m) => isOpenMatter(m) || isClosingMatter(m),
    d,
    file,
    index,
    busyMs
  );

/** The log's non-merged matters (open, closing, and closed), ordered by position, through the matter index. Without a log, none. */
export const readUnmergedMattersIndexed = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file),
  busyMs = DEFAULT_BUSY_MS
): MatterNow[] =>
  readMattersWhere(
    "status != 'merged'",
    (m) => !m.mergedInto,
    d,
    file,
    index,
    busyMs
  );

/** Matters citing records at or after `from`, so extraction decodes only those that can confirm its input window. */
export const readMattersSinceIndexed = (
  from: number,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file),
  busyMs = DEFAULT_BUSY_MS
): MatterNow[] =>
  syncAndRead(
    d,
    file,
    index,
    (db) =>
      db
        .query<{ matter_json: string }, [number]>(
          "select matter_json from matters where latest_ref_at >= ? order by position"
        )
        .all(from)
        .map((r) => JSON.parse(r.matter_json) as MatterNow),
    (fold) =>
      [...fold.byId.values()].filter((m) => {
        const at = latestRefAtOf(m);
        return at !== null && at >= from;
      }),
    busyMs
  ) ?? [];

/** The open and closing matters whose watch's `until` passed at `now`: what the watch loop looks at. */
export const readDueWatchesIndexed = (
  now: Date,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
) =>
  readOpenMattersIndexed(d, file, index).filter(
    (m) =>
      m.watch?.until !== undefined && Date.parse(m.watch.until) <= now.getTime()
  );

/** Matter `id` by primary key: undefined when absent; null when the log is unavailable or the index has no matters. */
export function readMatterByIdIndexed(
  id: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): MatterNow | null | undefined {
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

/** Earliest open/closing matter with primary `key`: undefined if none; null for an unavailable log or an index with no matters. */
export function readMatterByKeyIndexed(
  key: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): MatterNow | null | undefined {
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
  index = indexFileOf(file)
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
/** Ids of open matters he dismissed as new-matter cards (`control: dismissed`). */
export const readDismissedMatterIds = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX
) =>
  new Set(
    readOpenMattersIndexed(d, file, index).flatMap((m) =>
      m.dismissedAt ? [m.id] : []
    )
  );
