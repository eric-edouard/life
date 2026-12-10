import type { MatterNow } from "../../records/matter-event";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { MATTER_LOG } from "../store/memory-paths";
import type { AcceptedMatterEvent } from "./matter-events";
import { isClosingMatter, isOpenMatter } from "./matter-events";
import type { HiddenClosure } from "./matter-index";
import {
  DEFAULT_BUSY_MS,
  indexFileOf,
  latestRefAtOf,
  MATTER_INDEX,
  readHiddenClosuresFromLog,
  syncAndRead,
} from "./matter-index";

const byOpenedThenId = (a: MatterNow, b: MatterNow) =>
  (a.openedAt ?? "").localeCompare(b.openedAt ?? "") ||
  a.id.localeCompare(b.id);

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

/** Indexed merge resolver: follow chains with a cycle guard, otherwise return the id unchanged. */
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

/** Current matter and accepted events in one indexed snapshot, for Undo checks. */
export const readMatterWithEventsIndexed = (
  id: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): { now: MatterNow; events: AcceptedMatterEvent[] } | null | undefined =>
  syncAndRead(
    d,
    file,
    index,
    (db) => {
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
    },
    (fold) => {
      const now = fold.byId.get(id);
      return now ? { events: fold.accepted.get(id) ?? [], now } : undefined;
    }
  );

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

/** Compact hidden closures through the index; busy/newer-schema reads share the rebuild calculation. */
export const readHiddenClosuresIndexed = (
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
    (fold) => readHiddenClosuresFromLog(d, file, fold),
    busyMs
  ) ?? [];
