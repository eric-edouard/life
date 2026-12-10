import type { Database } from "bun:sqlite";
import { accessSync, constants } from "node:fs";
import { join } from "node:path";
import { readFileStamp } from "../../core/file-stamp";
import { digest } from "../../core/hash";
import { SyncLockTimeout, withSyncLock } from "../../core/lock";
import type { MatterNow } from "../../records/matter-event";
import { MatterEvent, sourcesOfMatter } from "../../records/matter-event";
import type { Deletions } from "../corrections/deletions";
import {
  isCut,
  isGone,
  NO_DELETIONS,
  refKeyOf,
} from "../corrections/deletions";
import { MATTER_LOG, OUT } from "../store/memory-paths";
import {
  forgetCursor,
  isRebuildable,
  openProjection,
  readProjectionStamp,
  removeProjection,
  syncFile,
  writeProjectionStamp,
} from "../store/projection";
import type {
  AcceptedMatterEvent,
  InstantOf,
  MatterFold,
} from "./matter-events";
import {
  emptyMatterFold,
  eventRefsOf,
  foldMatterEvents,
  isClosingMatter,
  isEventDeleted,
  isOpenMatter,
  readMatterLog,
  recordInstantsNow,
} from "./matter-events";
import { INDEX_VERSION, SCHEMA } from "./matter-index-schema";
// One disposable SQLite projection of the matter log (`memory/store/projection.ts`) for open, due, by-id, merge and
// extraction-window reads: grow and full rebuild each run in the engine's one `BEGIN IMMEDIATE`. `log_refs` scopes
// deletion rebuilds to refs cited by the log; the deletions stamp they produce is the store's `deletions` stamp.
export const MATTER_INDEX = join(OUT, "matter-index.sqlite");
export const indexFileOf = (file: string) =>
  file === MATTER_LOG ? MATTER_INDEX : `${file}.sqlite`;

const EMPTY_DELETIONS_STAMP = digest("sha256", "[[],[]]", 16);
const BUSY_SQLITE = /SQLITE_BUSY|SQLITE_LOCKED|database is locked/i;
export const DEFAULT_BUSY_MS = 10_000;
type MatterRowStatus = "open" | "closing" | "closed" | "merged";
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
/** Stamp only refs the log cites, so unrelated deletions never rebuild. */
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
export const latestRefAtOf = (m: MatterNow): number | null =>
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
      positions.get(m.id) ?? offsets.get(accepted[0]?.id ?? "") ?? 0,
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

/** Each event's place in the log, from `first` on: a matter's `position` is its first accepted event's. */
const placesOf = (events: readonly MatterEvent[], first: number) =>
  new Map(events.map((e, i) => [e.id, first + i]));

/** Deletes all rows and rebuilds the index from the whole log `events`, inside the engine's transaction. */
function rebuildInTx(
  db: Database,
  events: readonly MatterEvent[],
  d: Deletions
) {
  db.run(
    "delete from matters; delete from log_refs; delete from hidden_closures"
  );
  recordLogRefs(db, events);
  const instants = recordInstantsNow();
  const fold = foldMatterEvents(
    emptyMatterFold(),
    events.filter((e) => !isEventDeleted(e, d)),
    instants,
    d
  );
  upsertFoldMatters(db, fold, new Map(), placesOf(events, 0));
  const insertClosure = db.query(
    "insert into hidden_closures (id, closure_json) values (?, ?)"
  );
  for (const c of hiddenClosuresOf(events, d, instants, fold)) {
    insertClosure.run(c.id, JSON.stringify(c));
  }
}

/** Folds appended `events` into their matters' stored rows; missing matters, corrupt rows or repeated ids: false (rebuild). */
function growInTx(db: Database, events: readonly MatterEvent[], d: Deletions) {
  recordLogRefs(db, events);
  if (
    events.some(
      (e) =>
        isEventDeleted(e, d) &&
        !db.query("select 1 from matters where id = ?").get(e.matterId)
    )
  ) {
    return false;
  }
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
      const accepted = JSON.parse(row.accepted_json) as AcceptedMatterEvent[];
      if (accepted.some((event) => newEventIds.has(event.id))) {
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
  const first =
    db
      .query<{ n: number }, []>(
        "select coalesce(max(position), -1) + 1 as n from matters"
      )
      .get()?.n ?? 0;
  upsertFoldMatters(db, fold, positions, placesOf(events, first));
  return true;
}

const foldLog = (d: Deletions, file: string): MatterFold =>
  foldMatterEvents(
    emptyMatterFold(),
    readMatterLog(file).filter((e) => !isEventDeleted(e, d)),
    recordInstantsNow(),
    d
  );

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

/** Brings the index up to the log (a changed deletions stamp reads it whole again) and runs `read` on one snapshot. */
function syncThenRead<T>(
  db: Database,
  d: Deletions,
  file: string,
  read: (db: Database) => T
) {
  db.transaction(() => {
    if (readProjectionStamp(db, "deletions") !== deletionsStampFor(db, d)) {
      forgetCursor(db, file);
    }
    syncFile(db, file, MatterEvent, (events, reset) => {
      if (reset) {
        rebuildInTx(db, events, d);
        return;
      }
      return growInTx(db, events, d) ? undefined : "rebuild";
    });
    writeProjectionStamp(db, "deletions", deletionsStampFor(db, d));
  }).immediate();
  return db
    .transaction(() =>
      db.query("select 1 from matters limit 1").get() ? read(db) : null
    )
    .deferred();
}

/** Opens, reads and repairs the index while the caller holds its sibling lock: a corrupt or foreign store, once. */
function readIndexWithRecovery<T>(
  d: Deletions,
  file: string,
  index: string,
  read: (db: Database) => T,
  fallback: (fold: MatterFold) => T,
  busyMs: number
): T | null {
  for (let attempt = 0; ; attempt += 1) {
    let db: Database | undefined;
    try {
      const opened = openProjection(index, {
        busyMs,
        isLockHeld: true,
        keepNewer: true,
        schema: SCHEMA,
        version: INDEX_VERSION,
      });
      ({ db } = opened);
      if (opened.newer) {
        return fallbackRead(d, file, fallback);
      }
      const out = syncThenRead(db, d, file, read);
      return readLogStamp(file) ? out : null;
    } catch (e) {
      if (attempt > 0 || !isRebuildable(e)) {
        throw e;
      }
      db?.close();
      db = undefined;
      removeProjection(index);
    } finally {
      db?.close();
    }
  }
}

/** Locked read: null for unavailable/empty, undefined for absent. Busy/newer schema folds; corruption retries once. */
export function syncAndRead<T>(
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
      () =>
        readLogStamp(file)
          ? readIndexWithRecovery(d, file, index, read, fallback, busyMs)
          : null,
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

/** Ids only from an owner close or bad mark hidden whole by a deletion; never its words. */
export interface HiddenClosure {
  channels: string[];
  closedAt: number;
  id: string;
  people: string[];
}

/** A merged matter still exists; only absence from the deletion-filtered fold is hidden whole. */
function hiddenClosuresOf(
  events: readonly MatterEvent[],
  d: Deletions,
  instants: InstantOf,
  filtered?: MatterFold
): HiddenClosure[] {
  if (d.refs.size === 0 && d.cuts.size === 0) {
    return [];
  }
  const kept =
    filtered ??
    foldMatterEvents(
      emptyMatterFold(),
      events.filter((e) => !isEventDeleted(e, d)),
      instants,
      d
    );
  const all = foldMatterEvents(
    emptyMatterFold(),
    events,
    instants,
    NO_DELETIONS
  );
  return [...all.byId.values()]
    .filter(
      (m) =>
        !(kept.byId.has(m.id) || isGone(m.id, d)) &&
        (m.closed?.proof === "owner" || m.feedback === "not_useful")
    )
    .map((m) => ({
      channels: [
        ...new Set(
          sourcesOfMatter(m).flatMap((s) => (s.channel ? [s.channel] : []))
        ),
      ],
      closedAt: Date.parse(m.closed?.at ?? m.lastEventAt),
      id: m.id,
      people: m.people,
    }));
}

/** The closure reader's exceptional fallback, folded by the index owner. */
export const readHiddenClosuresFromLog = (
  d: Deletions,
  file: string,
  filtered: MatterFold
) => hiddenClosuresOf(readMatterLog(file), d, recordInstantsNow(), filtered);
