import type { Database } from "bun:sqlite";
import { accessSync, constants, existsSync } from "node:fs";
import { join } from "node:path";
import { readFileStamp } from "../../core/file-stamp";
import { digest } from "../../core/hash";
import { SyncLockTimeout, withSyncLock } from "../../core/lock";
import { openReadOnly } from "../../core/sqlite";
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

/** Events one grow slice folds: a long missing suffix grows in bounded batches, its rows written per slice. */
const GROW_SLICE = 500;

/** Loads the stored rows of `ids` into `fold` and their places into `positions`; absent ids are skipped. Throws on a corrupt row. */
function loadRowsInto(
  db: Database,
  ids: Iterable<string>,
  fold: MatterFold,
  positions = new Map<string, number>()
) {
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
  for (const id of ids) {
    const row = selectRow.get(id);
    if (!row) {
      continue;
    }
    positions.set(id, row.position);
    fold.byId.set(id, JSON.parse(row.matter_json) as MatterNow);
    fold.accepted.set(
      id,
      JSON.parse(row.accepted_json) as AcceptedMatterEvent[]
    );
    for (const [k, v] of JSON.parse(row.holds_json) as [
      string,
      MatterEvent,
    ][]) {
      fold.holds.set(k, v);
    }
  }
  return positions;
}

/** Folds one slice of appended `events` into their matters' stored rows; missing matters, corrupt rows or repeated ids: false (rebuild). */
function growSliceInTx(
  db: Database,
  events: readonly MatterEvent[],
  d: Deletions
) {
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
  const fold = emptyMatterFold();
  let positions: Map<string, number>;
  try {
    positions = loadRowsInto(db, new Set(kept.map((e) => e.matterId)), fold);
  } catch {
    return false;
  }
  const newEventIds = new Set(kept.map((e) => e.id));
  if (
    [...fold.accepted.values()].some((list) =>
      list.some((event) => newEventIds.has(event.id))
    )
  ) {
    return false;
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

/** Folds appended `events` in slices of `GROW_SLICE` (`growSliceInTx`): false asks a rebuild. */
function growInTx(db: Database, events: readonly MatterEvent[], d: Deletions) {
  for (let at = 0; at < events.length; at += GROW_SLICE) {
    if (!growSliceInTx(db, events.slice(at, at + GROW_SLICE), d)) {
      return false;
    }
  }
  return true;
}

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

/** Brings the index up to the log, in one `BEGIN IMMEDIATE` (a changed deletions stamp reads it whole again). */
function syncIndex(db: Database, d: Deletions, file: string) {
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
}

/** `read` on one snapshot of the index; null when it holds no matter. */
const readRows = <T>(db: Database, read: (db: Database) => T) =>
  db
    .transaction(() =>
      db.query("select 1 from matters limit 1").get() ? read(db) : null
    )
    .deferred();

/** Runs `run` on the opened index while the caller holds its sibling lock: an older or newer schema rebuilds; a corrupt or foreign store is removed and opened again, once. */
function withIndex<T>(
  index: string,
  busyMs: number,
  run: (db: Database) => T
): T {
  for (let attempt = 0; ; attempt += 1) {
    let db: Database | undefined;
    try {
      ({ db } = openProjection(index, {
        busyMs,
        isLockHeld: true,
        schema: SCHEMA,
        version: INDEX_VERSION,
      }));
      return run(db);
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

/** The last committed index, read without catching up: what a read answers while another process holds the lock. */
function readSnapshot<T>(index: string, read: (db: Database) => T) {
  if (!existsSync(index)) {
    return null;
  }
  let db: Database | undefined;
  try {
    db = openReadOnly(index);
    return readRows(db, read);
  } catch (e) {
    if (isRebuildable(e)) {
      return null;
    }
    throw e;
  } finally {
    db?.close();
  }
}

const isLockBusy = (e: unknown) =>
  matchesSqlite(BUSY_SQLITE, e) || e instanceof SyncLockTimeout;

/**
 * Locked read: null for unavailable/empty, undefined for absent. The index catches up to the log first; while another
 * process holds it past `busyMs`, the last committed snapshot answers (a few seconds behind, never the whole log).
 */
export function syncAndRead<T>(
  d: Deletions,
  file: string,
  index: string,
  read: (db: Database) => T,
  busyMs = DEFAULT_BUSY_MS
): T | null {
  try {
    return withSyncLock(
      `${index}.lock`,
      () => {
        if (!readLogStamp(file)) {
          return null;
        }
        const out = withIndex(index, busyMs, (db) => {
          syncIndex(db, d, file);
          return readRows(db, read);
        });
        return readLogStamp(file) ? out : null;
      },
      10,
      busyMs
    );
  } catch (e) {
    if (isLockBusy(e)) {
      return readSnapshot(index, read);
    }
    throw e;
  }
}

/** Thrown when another process held the index past the wait: the writer refuses its drafts as `busy`. */
export class MatterIndexBusy extends Error {
  override name = "MatterIndexBusy";
}

/**
 * Runs `write` on a fold of the `ids` matters' stored rows under the index lock, the index caught up to the log before
 * and grown by what `write` appended after: two processes never validate on one revision, and nothing reads the log
 * whole. Throws `MatterIndexBusy` when the lock or the store stays held past `busyMs`.
 */
export function writeOnMatterRows<T>(
  d: Deletions,
  file: string,
  ids: Iterable<string>,
  write: (fold: MatterFold) => T,
  busyMs = DEFAULT_BUSY_MS
): T {
  const index = indexFileOf(file);
  try {
    return withSyncLock(
      `${index}.lock`,
      () => {
        const fold = withIndex(index, busyMs, (db) => {
          syncIndex(db, d, file);
          const rows = emptyMatterFold();
          loadRowsInto(db, ids, rows);
          return rows;
        });
        const out = write(fold);
        withIndex(index, busyMs, (db) => syncIndex(db, d, file));
        return out;
      },
      10,
      busyMs
    );
  } catch (e) {
    if (isLockBusy(e)) {
      throw new MatterIndexBusy(index);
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
  kept: MatterFold
): HiddenClosure[] {
  if (d.refs.size === 0 && d.cuts.size === 0) {
    return [];
  }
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
