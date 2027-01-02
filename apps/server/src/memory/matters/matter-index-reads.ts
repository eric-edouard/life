import type { Database, SQLQueryBindings } from "bun:sqlite";

import { DAY, iso } from "../../core/clock";
import { readFileStamp } from "../../core/file-stamp";
import type { MatterNow } from "../../records/matter-event";
import { ASK_WITHIN_DAYS } from "../asks/what-waits";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { MATTER_LOG } from "../store/memory-paths";
import { rawRowDecoderOf, rawRowsOf } from "../store/projection";

const decodeAcceptedEvents = rawRowDecoderOf<AcceptedMatterEvent[]>();
const decodeMatterNow = rawRowDecoderOf<MatterNow>();
const decodeHiddenClosure = rawRowDecoderOf<HiddenClosure>();
import type { MatterBatchItem } from "./matter-candidates";
import { POLICY_LOOKBACK_DAYS } from "./matter-due";
import type { AcceptedMatterEvent } from "./matter-events";
import type { HiddenClosure } from "./matter-index";
import {
  DEFAULT_BUSY_MS,
  indexFileOf,
  MATTER_INDEX,
  readLogStamp,
  syncAndRead,
  syncAndReadCurrent,
} from "./matter-index";
import { MARKED_WHERE } from "./matter-index-schema";
import { arrivalMatchKeysOf } from "./matter-match-keys";

const byOpenedThenId = (a: MatterNow, b: MatterNow) =>
  (a.openedAt ?? "").localeCompare(b.openedAt ?? "") ||
  a.id.localeCompare(b.id);

/** The index's matters matching `where`, by position; null when the log is unavailable or the index holds none. */
const queryMatters = (
  where: string,
  d: Deletions,
  file: string,
  args: SQLQueryBindings[] = [],
  index: string = indexFileOf(file),
  busyMs: number = DEFAULT_BUSY_MS
): MatterNow[] | null =>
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
  );

const readMattersWhere = (
  ...query: Parameters<typeof queryMatters>
): MatterNow[] => queryMatters(...query) ?? [];

export const SWEEP_CANDIDATES = `id in (
 select id from matters indexed by matters_by_sweep where status in ('open', 'closing') and sweep_at <= $now
 union select id from matters indexed by matters_by_ask_due where status in ('open', 'closing') and ask_due_at <= $ask
 union select id from matters indexed by matters_by_changed where status = 'open' and changed_at >= $changed
 union select id from matters indexed by matters_by_quiet where status = 'open' and quiet_at <= $now
)`;
export const HAND_OUT_CANDIDATES =
  "status = 'open' and iif(json_valid(matter_json), json_extract(matter_json, '$.nextStep.kind'), null) = 'do'";

/** How long a closed matter stays in reach: an arrival may reopen it, the sweep still reads it. */
export const REOPEN_WINDOW_MS = 30 * DAY;

/** The log's open and closing matters, through the matter index. Without a log, none. */
export const readOpenMatters = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file),
  busyMs = DEFAULT_BUSY_MS
): MatterNow[] =>
  readMattersWhere("status in ('open', 'closing')", d, file, [], index, busyMs);

/** Merge two ordered index ranges so the limit stops both scans in log order. */
export const ARRIVAL_PREFIX = `select matter_json as raw_json, position from matters where status = 'open'
union all select matter_json, position from matters where status = 'closing'
order by position limit ?`;

export const readArrivalPrefix = (
  limit: number,
  d: Deletions,
  file: string,
  index = indexFileOf(file)
): MatterNow[] =>
  syncAndRead(d, file, index, (db) =>
    rawRowsOf<MatterNow>(db, ARRIVAL_PREFIX, limit)
  ) ?? [];

/** Superset of step holders. Projection resolves which steps still stand and breaks ties. */
export const readStepHolders = (
  refs: readonly string[],
  d = deletionsNow(),
  file = MATTER_LOG
): MatterNow[] =>
  readMattersWhere(
    "id in (select id from matter_matches where key in (select value from json_each(?))) and status != 'merged'",
    d,
    file,
    [JSON.stringify(refs.map((r) => `ref:${r}`))]
  );

/** The log's non-merged matters (open, closing, and closed), ordered by position, through the matter index. Without a log, none. */
export const readUnmergedMatters = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): MatterNow[] => readMattersWhere("status != 'merged'", d, file, [], index);

/** What names a matter, and nothing it rests on. */
export interface MatterName {
  /** Its newest event's instant. */
  at: string;
  goal: string;
  id: string;
  status: "closed" | "closing" | "open";
  title?: string;
}

/**
 * `read` of the matters as the log and what he deleted have them now, for a read that must never show what an index behind
 * them would. Null where no log is; throws while it can't be read or another process keeps the index from catching up.
 */
function readMattersCurrent<T>(
  d: Deletions,
  file: string,
  read: (db: Database) => T
): T | null {
  const out = syncAndReadCurrent(d, file, indexFileOf(file), read);
  if (
    out === null &&
    !readLogStamp(file) &&
    (readFileStamp(file)?.size ?? 0) > 0
  ) {
    throw new Error("The matter log can't be read.");
  }
  return out;
}

/** Refuses (`readMattersCurrent`) unless every read of the matters from here on is as new as this call. */
export const requireCurrentMatters = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG
): void => {
  readMattersCurrent(d, file, () => true);
};

/** Every matter's name, open or closed, without decoding any matter, current or refused (`readMattersCurrent`); one Life closed as junk has none worth finding. */
export function readMatterNames(
  d: Deletions = deletionsNow(),
  file = MATTER_LOG
): MatterName[] {
  const rows = readMattersCurrent(d, file, (db) =>
    rawRowsOf<
      Omit<MatterName, "at" | "title"> & {
        changedAt: number;
        title: string | null;
      }
    >(
      db,
      `select json_object('id', id, 'status', status, 'changedAt', changed_at,
         'goal', json_extract(matter_json, '$.goal'), 'title', json_extract(matter_json, '$.title')) as raw_json
       from matters where status != 'merged' and json_valid(matter_json)
       and json_extract(matter_json, '$.closed.why') is not 'junked'
       order by changed_at desc`
    )
  );
  return (rows ?? []).map(({ changedAt, title, ...m }) => ({
    ...m,
    at: iso(changedAt),
    ...(title === null ? {} : { title }),
  }));
}

/** Indexed superset of due, owed, quiet and policy-changed candidates; precise gates remain shared pure rules. */
export const readSweepMatters = (
  now: Date,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG
): MatterNow[] =>
  syncAndRead(d, file, indexFileOf(file), (db) =>
    rawRowsOf<MatterNow>(
      db,
      `select matter_json as raw_json from matters where ${SWEEP_CANDIDATES} order by position`,
      {
        $now: now.getTime(),
        $ask: now.getTime() + (ASK_WITHIN_DAYS + 1) * DAY,
        $changed: now.getTime() - POLICY_LOOKBACK_DAYS * DAY,
      }
    )
  ) ?? [];

/** Only open matters with a do direction can pass automatic assignment gate. */
export const readAutomaticAssignmentCandidates = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG
): MatterNow[] =>
  syncAndRead(d, file, indexFileOf(file), (db) =>
    rawRowsOf<MatterNow>(
      db,
      `select matter_json as raw_json from matters indexed by matters_by_do where ${HAND_OUT_CANDIDATES} order by position`
    )
  ) ?? [];

/** Arrival matches from search keys; closed matches must also be recent or explicitly marked by him. */
export const readArrivalMatters = (
  now: Date,
  d: Deletions,
  file: string,
  {
    items,
    refOf = (r) => r,
  }: { items: readonly MatterBatchItem[]; refOf?: (ref: string) => string }
): MatterNow[] =>
  syncAndRead(d, file, indexFileOf(file), (db) => {
    const keys = new Set(arrivalMatchKeysOf(items));
    const people = new Set(items.flatMap((i) => i.people.map(refOf)));
    // Aliases stay owner-controlled at read time; search only person keys, never decoded matter rows.
    for (const row of db
      .query<{ key: string }, []>(
        "select distinct key from matter_matches where key >= 'person:' and key < 'person;' "
      )
      .all()) {
      if (people.has(refOf(row.key.slice("person:".length)))) {
        keys.add(row.key);
      }
    }
    if (keys.size === 0) {
      return [];
    }
    return rawRowsOf<MatterNow>(
      db,
      `select matter_json as raw_json from matters where id in
    (select id from matter_matches where key in (select value from json_each(?)))
    and (status in ('open', 'closing') or (status = 'closed' and (changed_at >= ? or ${MARKED_WHERE}))) order by position`,
      JSON.stringify([...keys]),
      now.getTime() - REOPEN_WINDOW_MS
    );
  }) ?? [];

/** Matters citing records at or after `from`, so extraction decodes only those that can confirm its input window. */
export const readMattersSince = (
  from: number,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file),
  busyMs = DEFAULT_BUSY_MS
): MatterNow[] =>
  readMattersWhere("latest_ref_at >= ?", d, file, [from], index, busyMs);

/** Matter `id` by primary key: undefined when absent; null when the log is unavailable or the index has no matters. */
export function readMatterById(
  id: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): MatterNow | null | undefined {
  const rows = queryMatters("id = ?", d, file, [id], index);
  return rows ? rows[0] : rows;
}

/** Earliest open/closing matter with primary `key`: undefined if none; null for an unavailable log or an index with no matters. */
export function readMatterByKey(
  key: string,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): MatterNow | null | undefined {
  const where = "primary_ref = ? and status in ('open', 'closing')";
  const rows = queryMatters(where, d, file, [key], index);
  return rows ? rows.sort(byOpenedThenId)[0] : rows;
}

/** The matters that changed last, newest first, merged ones aside: what Life's window lists under Memory. */
export const readLatestChangedMatters = (
  limit: number,
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): { changedAt: string; id: string }[] | null =>
  syncAndRead(d, file, index, (db) =>
    db
      .query<{ changed_at: number; id: string }, [number]>(
        "select id, changed_at from matters where status != 'merged' order by changed_at desc limit ?"
      )
      .all(limit)
      .map((r) => ({ changedAt: iso(r.changed_at), id: r.id }))
  );

/** The matters of these ids that are there; null when the log is unavailable. */
export const readMattersByIds = (
  ids: readonly string[],
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = indexFileOf(file)
): MatterNow[] | null =>
  queryMatters(
    "status != 'merged' and id in (select value from json_each(?))",
    d,
    file,
    [JSON.stringify(ids)],
    index
  );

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
    for (const seen = new Set([id]); now !== undefined && merges.has(now);) {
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
/** Ids of open matters he dismissed (`control: dismissed`). */
export const readDismissedMatterIds = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  index = MATTER_INDEX
) =>
  new Set(
    readOpenMatters(d, file, index).flatMap((m) =>
      typeof m.dismissedAt === "string" && m.dismissedAt !== "" ? [m.id] : []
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
          events: decodeAcceptedEvents(row.accepted_json),
          now: decodeMatterNow(row.matter_json),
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
        .map((r) => decodeHiddenClosure(r.closure_json)),
    busyMs
  ) ?? [];
