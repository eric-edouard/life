import type { Database } from "bun:sqlite";
import { accessSync, constants, existsSync } from "node:fs";
import { join } from "node:path";

import { DAY } from "../../core/clock";
import { readFileStamp } from "../../core/file-stamp";
import { digest } from "../../core/hash";
import { SyncLockTimeout, withSyncLock } from "../../core/lock";
import { canDeleteOpenFiles } from "../../core/platform";
import { openReadOnly, readOnlyKept } from "../../core/sqlite";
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
  isBusy,
  isFileSyncNeeded,
  isRebuildable,
  openProjection,
  rawRowDecoderOf,
  readProjectionStamp,
  readUserVersion,
  removeProjection,
  syncFile,
  writeProjectionStamp,
} from "../store/projection";
import { isOwedByHim } from "./matter-due";
import type {
  AcceptedMatterEvent,
  InstantOf,
  MatterFold,
} from "./matter-events";
import {
  emptyMatterFold,
  eventRefsOf,
  foldVisibleMatterEvents,
  isActionableStepKind,
  isClosingMatter,
  isEventDeleted,
  isOpenMatter,
  projectMatterEvents,
  recordInstantsNow,
} from "./matter-events";
import { INDEX_VERSION, SCHEMA } from "./matter-index-schema";
import { datedLookAtOf, judgingLookAtOf } from "./matter-look";
import { matterMatchKeysOf } from "./matter-match-keys";
// Disposable log projection: synchronize under one transaction, then query candidate, ID, merge or extraction windows.
// log_refs scopes deletion rebuilds; due bounds and arrival keys decode candidates only.
export const MATTER_INDEX = join(OUT, "matter-index.sqlite");
export const indexFileOf = (file: string) =>
  file === MATTER_LOG ? MATTER_INDEX : `${file}.sqlite`;

const EMPTY_DELETIONS_STAMP = digest("sha256", "[[],[]]", 16);
export const DEFAULT_BUSY_MS = 10_000;
// Local-day closure is checked precisely after this conservative instant bound.
const QUIET_CANDIDATE_DAYS = 6;
type MatterRowStatus = "open" | "closing" | "closed" | "merged";
const statusOf = (m: MatterNow): MatterRowStatus => {
  if (typeof m.mergedInto === "string" && m.mergedInto !== "") {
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
/** Stamp only refs the log cites, so unrelated deletions never rebuild. */
function deletionsStampFor(db: Database, d: Deletions): string {
  if (d.refs.size === 0 && d.cuts.size === 0) {
    return EMPTY_DELETIONS_STAMP;
  }
  const hasRef = db.query<{ one: number }, [string]>(
    "select 1 as one from log_refs where ref = ?"
  );
  const inLog = (r: string) => hasRef.get(refKeyOf(r)) !== null;
  const gone = [...d.refs].filter(inLog).sort((a, b) => a.localeCompare(b));
  const cut = [...d.cuts.keys()]
    .filter((r) => isCut(r, d) && inLog(r))
    .sort((a, b) => a.localeCompare(b));
  if (gone.length === 0 && cut.length === 0) {
    return EMPTY_DELETIONS_STAMP;
  }
  return digest("sha256", JSON.stringify([gone, cut]), 16);
}

/** The newest record extraction can confirm, or null for a merged/dropped matter. */
export const latestRefAtOf = (m: MatterNow): number | null =>
  (typeof m.mergedInto === "string" && m.mergedInto !== "") ||
  m.closed?.ending === "dropped"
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
  // Holds are keyed `<matter id> <field>`.
  const holdsByMatter = Map.groupBy(fold.holds, ([k]) =>
    k.slice(0, k.indexOf(" "))
  );
  const upsert = db.query(
    `insert or replace into matters
      (id, position, status, merged_into, primary_ref, latest_ref_at, changed_at, matter_json, holds_json, accepted_json, sweep_at, ask_due_at, quiet_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, case when ? then ? end)`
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
      Date.parse(m.lastEventAt),
      JSON.stringify(m),
      JSON.stringify(holdsByMatter.get(m.id) ?? []),
      JSON.stringify(accepted),
      (() => {
        const next = Math.min(datedLookAtOf(m), judgingLookAtOf(m));
        return Number.isFinite(next) ? next : null;
      })(),
      (() => {
        const askDue = Math.min(
          ...m.steps.flatMap((step) =>
            typeof step.due === "string" &&
            step.due !== "" &&
            !step.ending &&
            isOwedByHim(step.kind ?? "to_do")
              ? [Date.parse(step.due)]
              : []
          )
        );
        return Number.isFinite(askDue) ? askDue : null;
      })(),
      !m.watch &&
        m.control !== "owner" &&
        !m.steps.some(
          (step) => !step.ending && isActionableStepKind(step.kind)
        ),
      Math.max(
        Date.parse(m.lastEventAt),
        latestRefAtOf(m) ?? 0,
        Date.parse(m.deadline ?? "") || 0
      ) +
        QUIET_CANDIDATE_DAYS * DAY
    );
    db.query("delete from matter_matches where id = ?").run(m.id);
    const match = db.query(
      "insert or ignore into matter_matches (key, id) values (?, ?)"
    );
    for (const key of matterMatchKeysOf(m)) {
      match.run(key, m.id);
    }
  }
}

/** Records every ref cited by `events` (normalized with `refKeyOf`) into `log_refs`. */
function recordLogRefs(db: Database, events: readonly MatterEvent[]) {
  const insert = db.query<void, [string]>(
    "insert or ignore into log_refs (ref) values (?)"
  );
  for (const key of new Set(
    events.flatMap((e) => eventRefsOf(e).map(refKeyOf))
  )) {
    insert.run(key);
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
    "delete from matters; delete from matter_matches; delete from log_refs; delete from hidden_closures"
  );
  recordLogRefs(db, events);
  const instants = recordInstantsNow();
  const fold = foldVisibleMatterEvents(emptyMatterFold(), events, instants, d);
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
const loadRowsInto = (
  db: Database,
  ids: Iterable<string>,
  fold: MatterFold,
  positions = new Map<string, number>()
): Map<string, number> => {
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
  const decodeMatterNow = rawRowDecoderOf<MatterNow>();
  const decodeAcceptedEvents = rawRowDecoderOf<AcceptedMatterEvent[]>();
  const decodeHolds = rawRowDecoderOf<[string, MatterEvent][]>();
  for (const id of ids) {
    const row = selectRow.get(id);
    if (!row) {
      continue;
    }
    positions.set(id, row.position);
    fold.byId.set(id, decodeMatterNow(row.matter_json));
    fold.accepted.set(id, decodeAcceptedEvents(row.accepted_json));
    for (const [k, v] of decodeHolds(row.holds_json)) {
      fold.holds.set(k, v);
    }
  }
  return positions;
};

/** Folds one slice of appended `events` into their matters' stored rows; missing matters, corrupt rows or repeated ids: false (rebuild). */
const isSliceGrownInTx = (
  db: Database,
  events: readonly MatterEvent[],
  d: Deletions
): boolean => {
  recordLogRefs(db, events);
  if (
    events.some(
      (e) =>
        isEventDeleted(e, d) &&
        db.query("select 1 from matters where id = ?").get(e.matterId) === null
    )
  ) {
    return false;
  }
  const kept = events.filter((e) => !isEventDeleted(e, d));
  const fold = emptyMatterFold();
  let positions: Map<string, number>;
  try {
    positions = loadRowsInto(db, new Set(events.map((e) => e.matterId)), fold);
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
  foldVisibleMatterEvents(fold, events, recordInstantsNow(), d);
  const first =
    db
      .query<{ n: number }, []>(
        "select coalesce(max(position), -1) + 1 as n from matters"
      )
      .get()?.n ?? 0;
  upsertFoldMatters(db, fold, positions, placesOf(events, first));
  return true;
};

/** Folds appended `events` in slices of `GROW_SLICE` (`isSliceGrownInTx`): false asks a rebuild. */
const isGrownInTx = (
  db: Database,
  events: readonly MatterEvent[],
  d: Deletions
): boolean => {
  for (let at = 0; at < events.length; at += GROW_SLICE) {
    if (!isSliceGrownInTx(db, events.slice(at, at + GROW_SLICE), d)) {
      return false;
    }
  }
  return true;
};

/** A readable, nonempty log's stamp; null means the log cannot establish which matters exist. */
export const readLogStamp = (
  file: string
): ReturnType<typeof readFileStamp> | null => {
  try {
    accessSync(file, constants.R_OK);
    const log = readFileStamp(file);
    return log && log.size > 0 ? log : null;
  } catch {
    return null;
  }
};

/** Whether the index `db` holds what he deleted applied as of `d`: the last committed one a busy read answers from may not. */
const areDeletionsApplied = (db: Database, d: Deletions): boolean =>
  readProjectionStamp(db, "deletions") === deletionsStampFor(db, d);

/** Brings the index up to the log, in one `BEGIN IMMEDIATE` (a changed deletions stamp reads it whole again); one already up to it is not written. */
const syncIndex = (db: Database, d: Deletions, file: string): void => {
  db.transaction(() => {
    if (!areDeletionsApplied(db, d)) {
      forgetCursor(db, file);
    }
    syncFile(db, file, MatterEvent, (events, reset) => {
      if (reset) {
        rebuildInTx(db, events, d);
        return undefined;
      }
      return isGrownInTx(db, events, d) ? undefined : "rebuild";
    });
    const stamp = deletionsStampFor(db, d);
    if (readProjectionStamp(db, "deletions") !== stamp) {
      writeProjectionStamp(db, "deletions", stamp);
    }
  }).immediate();
};

/** `read` of the index, null when it holds no matter: the caller's transaction. */
const rowsInTx = <T>(db: Database, read: (db: Database) => T): T | null =>
  db.query("select 1 from matters limit 1").get() !== null ? read(db) : null;

/** `read` on one snapshot of the index; null when it holds no matter. */
const readRows = <T>(db: Database, read: (db: Database) => T): T | null =>
  db.transaction(() => rowsInTx(db, read)).deferred();

/**
 * `read` of an index that already covers the log and `d`, checked in the snapshot it reads: no lock, nothing written. Null
 * when it doesn't cover them or can't be read: the locked read brings it up or rebuilds it. The connection is kept
 * only where `canDeleteOpenFiles`: elsewhere a kept one would block another process's rebuild.
 */
const readCovered = <T>(
  d: Deletions,
  file: string,
  index: string,
  read: (db: Database) => T
): { rows: T | null } | null => {
  let db: Database | undefined;
  try {
    const opened = canDeleteOpenFiles
      ? readOnlyKept(index)
      : openReadOnly(index);
    db = opened;
    if (!opened) {
      return null;
    }
    return opened
      .transaction(() =>
        readUserVersion(opened) === INDEX_VERSION &&
        !isFileSyncNeeded(opened, file) &&
        areDeletionsApplied(opened, d)
          ? { rows: rowsInTx(opened, read) }
          : null
      )
      .deferred();
  } catch {
    // Whatever it is, the locked read meets it again and handles or throws it.
    return null;
  } finally {
    if (!canDeleteOpenFiles) {
      db?.close();
    }
  }
};

/** Runs `run` on the opened index while the caller holds its sibling lock: an older or newer schema rebuilds; a corrupt or foreign store is removed and opened again, once. */
const withIndex = <T>(
  index: string,
  busyMs: number,
  run: (db: Database) => T
): T => {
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
    } catch (error) {
      if (attempt > 0 || !isRebuildable(error)) {
        throw error;
      }
      db?.close();
      db = undefined;
      removeProjection(index);
    } finally {
      db?.close();
    }
  }
};

/** The last committed index, read without catching up: what a read answers while another process holds the lock. */
const readSnapshot = <T>(
  index: string,
  read: (db: Database) => T
): T | null => {
  if (!existsSync(index)) {
    return null;
  }
  let db: Database | undefined;
  try {
    db = openReadOnly(index);
    return readRows(db, read);
  } catch (error) {
    if (isRebuildable(error)) {
      return null;
    }
    throw error;
  } finally {
    db?.close();
  }
};

/** Whether `e` says another process held the index past the wait: a read answers its snapshot, a write refuses `busy`. */
export const isLockBusy = (e: unknown): boolean =>
  isBusy(e) || e instanceof SyncLockTimeout;

/** `syncAndRead` for a read that must not be behind the log or what he deleted: it throws (`isLockBusy`) where that one answers the last committed snapshot. */
export const syncAndReadCurrent = <T>(
  d: Deletions,
  file: string,
  index: string,
  read: (db: Database) => T,
  busyMs = DEFAULT_BUSY_MS
): T | null => {
  const covered = readCovered(d, file, index, read);
  if (covered) {
    return readLogStamp(file) ? covered.rows : null;
  }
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
};

/** Null for unavailable/empty, undefined for absent. An index that covers the log answers without the lock (`readCovered`); else, under it, the index catches up to the log first; while another process holds it past `busyMs`, the last committed snapshot answers (a few seconds behind, never the whole log). */
export const syncAndRead = <T>(
  d: Deletions,
  file: string,
  index: string,
  read: (db: Database) => T,
  busyMs = DEFAULT_BUSY_MS
): T | null => {
  try {
    return syncAndReadCurrent(d, file, index, read, busyMs);
  } catch (error) {
    if (isLockBusy(error)) {
      return readSnapshot(index, read);
    }
    throw error;
  }
};

/** Runs `write` on a fold of the `ids` matters' stored rows under the index lock, the index caught up to the log before and grown by what `write` appended after: two processes never validate on one revision, and nothing reads the log whole. Another process holding the lock or the store past `busyMs` throws (`isLockBusy`). */
export function writeOnMatterRows<T>(
  d: Deletions,
  file: string,
  ids: Iterable<string>,
  write: (fold: MatterFold) => T,
  busyMs = DEFAULT_BUSY_MS
): T {
  const index = indexFileOf(file);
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
  return projectMatterEvents(events, instants, NO_DELETIONS)
    .matters.filter(
      (m) =>
        !(kept.byId.has(m.id) || isGone(m.id, d)) &&
        (m.closed?.proof === "owner" || m.feedback === "not_useful")
    )
    .map((m) => ({
      channels: [
        ...new Set(
          sourcesOfMatter(m).flatMap((s) =>
            typeof s.channel === "string" && s.channel !== "" ? [s.channel] : []
          )
        ),
      ],
      closedAt: Date.parse(m.closed?.at ?? m.lastEventAt),
      id: m.id,
      people: m.people,
    }));
}
