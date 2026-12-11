import type { SQLQueryBindings } from "bun:sqlite";
import type { MatterNow } from "../../records/matter-event";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { MATTER_LOG } from "../store/memory-paths";
import { rawRowsOf } from "../store/projection";
import type { AcceptedMatterEvent } from "./matter-events";
import type { HiddenClosure } from "./matter-index";
import {
  DEFAULT_BUSY_MS,
  indexFileOf,
  MATTER_INDEX,
  syncAndRead,
} from "./matter-index";

const byOpenedThenId = (a: MatterNow, b: MatterNow) =>
  (a.openedAt ?? "").localeCompare(b.openedAt ?? "") ||
  a.id.localeCompare(b.id);

const readMattersWhere = (
  where: string,
  d: Deletions,
  file: string,
  index: string,
  busyMs: number,
  ...args: SQLQueryBindings[]
): MatterNow[] =>
  syncAndRead(
    d,
    file,
    index,
    (db) =>
      rawRowsOf<MatterNow>(
        db,
        `select matter_json as raw_json from matters where ${where} order by position`,
        ...args
      ),
    busyMs
  ) ?? [];

/** The log's open and closing matters, through the matter index. Without a log, none. */
export const readOpenMatters = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file),
  busyMs = DEFAULT_BUSY_MS
): MatterNow[] =>
  readMattersWhere("status in ('open', 'closing')", d, file, index, busyMs);

/** The log's non-merged matters (open, closing, and closed), ordered by position, through the matter index. Without a log, none. */
export const readUnmergedMatters = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file),
  busyMs = DEFAULT_BUSY_MS
): MatterNow[] =>
  readMattersWhere("status != 'merged'", d, file, index, busyMs);

/** The sweep's matters: open and closing, and those closed since `closedSince` (ms), whose last event is that recent. */
export const readSweepMatters = (
  closedSince: number,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG
): MatterNow[] =>
  readMattersWhere(
    "status in ('open', 'closing') or (status = 'closed' and changed_at >= ?)",
    d,
    file,
    indexFileOf(file),
    DEFAULT_BUSY_MS,
    closedSince
  );

/**
 * What an arrival can touch (`relevantMattersOf`'s shown matters): open and closing, those whose last event is since
 * `since` (ms), and those he marked; never the closed history (case matters-arrival-bounded-reads).
 */
export const readArrivalMatters = (
  since: number,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG
): MatterNow[] =>
  readMattersWhere(
    "status in ('open', 'closing') or (status = 'closed' and (changed_at >= ? or json_extract(matter_json, '$.feedback') is not null))",
    d,
    file,
    indexFileOf(file),
    DEFAULT_BUSY_MS,
    since
  );

/** Matters citing records at or after `from`, so extraction decodes only those that can confirm its input window. */
export const readMattersSince = (
  from: number,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file),
  busyMs = DEFAULT_BUSY_MS
): MatterNow[] =>
  readMattersWhere("latest_ref_at >= ?", d, file, index, busyMs, from);

/** Matter `id` by primary key: undefined when absent; null when the log is unavailable or the index has no matters. */
export function readMatterById(
  id: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): MatterNow | null | undefined {
  return syncAndRead(
    d,
    file,
    index,
    (db) =>
      rawRowsOf<MatterNow>(
        db,
        "select matter_json as raw_json from matters where id = ?",
        id
      )[0]
  );
}

/** Earliest open/closing matter with primary `key`: undefined if none; null for an unavailable log or an index with no matters. */
export function readMatterByKey(
  key: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): MatterNow | null | undefined {
  return syncAndRead(
    d,
    file,
    index,
    (db) =>
      rawRowsOf<MatterNow>(
        db,
        "select matter_json as raw_json from matters where primary_ref = ? and status in ('open', 'closing')",
        key
      ).sort(byOpenedThenId)[0]
  );
}

/** Indexed merge resolver: follow chains with a cycle guard, otherwise return the id unchanged. */
export function readMergedInto(
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
) {
  const rows =
    syncAndRead(d, file, index, (db) =>
      db
        .query<{ id: string; merged_into: string }, []>(
          "select id, merged_into from matters where status = 'merged' and merged_into is not null"
        )
        .all()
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
    readOpenMatters(d, file, index).flatMap((m) =>
      m.dismissedAt ? [m.id] : []
    )
  );

/** Current matter and accepted events in one indexed snapshot, for Undo checks. */
export const readMatterWithEvents = (
  id: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): { now: MatterNow; events: AcceptedMatterEvent[] } | null | undefined =>
  syncAndRead(d, file, index, (db) => {
    const row = db
      .query<{ matter_json: string; accepted_json: string }, [string]>(
        "select matter_json, accepted_json from matters where id = ?"
      )
      .get(id);
    return row
      ? {
          events: JSON.parse(row.accepted_json) as AcceptedMatterEvent[],
          now: JSON.parse(row.matter_json) as MatterNow,
        }
      : undefined;
  });

/** Dynamically folds `m.people` through `refOf` at read time (deduplicated). */
export function resolveMatterPeople(
  m: MatterNow,
  refOf: (ref: string) => string
): MatterNow {
  const folded = [...new Set(m.people.map((p) => refOf(p)))];
  return folded.length === m.people.length &&
    folded.every((p, i) => p === m.people[i])
    ? m
    : { ...m, people: folded };
}

/** Compact hidden closures through the index (a busy index answers from its last snapshot). */
export const readHiddenClosures = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file),
  busyMs = DEFAULT_BUSY_MS
): HiddenClosure[] =>
  syncAndRead(
    d,
    file,
    index,
    (db) =>
      db
        .query<{ closure_json: string }, []>(
          "select closure_json from hidden_closures"
        )
        .all()
        .map((r) => JSON.parse(r.closure_json) as HiddenClosure),
    busyMs
  ) ?? [];
