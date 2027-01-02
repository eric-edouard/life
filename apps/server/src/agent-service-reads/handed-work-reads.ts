import type { Database } from "bun:sqlite";

import { z } from "zod";

import { parseJsonWith } from "../core/json";
import { requestedWorkSince } from "../core/settings";
import { ASK_TOLD } from "../events/events";
import { readCursor } from "./agent-service-read";
import type { SelectedEvent } from "./turn-event-reads";
import { handedCountOf, lastSweptEnd } from "./turn-event-reads";
import { isHisOwn } from "./wake-policy";

// What Life owes on work handed on from his thread (`handed_work`): where its result goes, the result and its delivery,
// one stored record per handed ask (a cursor). Written by `agent-service/store/handed-results.ts` alone.

const HandedResultSchema = z.object({
  at: z.string(),
  isFailure: z.boolean(),
  readAt: z.string().nullable(),
  text: z.string(),
});

/** A handed ask's result, as the assignment it reports to reads it. */
export type HandedResult = z.infer<typeof HandedResultSchema>;

export const HandedRecordSchema = z.object({
  ask: z.string(),
  card: z
    .object({
      id: z.string(),
      isFailure: z.literal(true).optional(),
      isQuiet: z.literal(true).optional(),
      refs: z.array(z.string()).readonly(),
      text: z.string(),
    })
    .optional(),
  deliveredAt: z.string().optional(),
  failureToldAt: z.string().optional(),
  reportsTo: z.string().optional(),
  result: HandedResultSchema.optional(),
  stoppedAt: z.string().optional(),
});

/**
 * One handed ask: its told ask's id, the assignment its result goes to (none: his conversation), its delivery and its
 * result. `card`: the card its ended work left to tell him instead, with the words his conversation gets if that card
 * never notifies him (`isFailure`: they say it ended without a result; `isQuiet`: they
 * come with no notification). `failureToldAt`: when he was last told that the
 * work on it, still open, keeps failing (`tellStillFailing`); the result is still owed.
 * `stoppedAt`: when the owner stopped this handed work from the under-way row (`ask_life` `stop` + `handed`).
 */
export type HandedRecord = z.infer<typeof HandedRecordSchema>;

export interface HandedRow {
  /** When it was handed over. */
  at: string;
  entry: number;
  record: HandedRecord;
}

/** Parses one stored `handed_work` cursor record (`HandedRecordSchema`). */
export const parseHandedRecord = (raw: string): HandedRecord =>
  parseJsonWith(raw, HandedRecordSchema, "handed_work record");

/** Shared SQL join clause pairing `handed_work h` with its `cursor c` record. */
export const handedCursorJoin = (kind: "inner" | "left" = "inner"): string =>
  `${kind === "left" ? "left " : ""}join cursor c on c.name = 'work:' || h.entry_id || ':' || h.ask`;

const AwaitedResultsSchema = z.object({
  at: z.string(),
  results: z.array(z.string()),
  subject: z.string().optional(),
});

const WorkReportedSchema = z.object({
  at: z.string(),
  entry: z.number(),
  from: z.string(),
});

/** The record name of ask `ask` handed on from entry `entry`: the entry first, so his deletion of the entry finds each. */
export const handedRecordName = (entry: number, ask: string): string =>
  `work:${entry}:${ask}`;

/** The handed asks of `assignment` still his and of this period, oldest first; past `after` (a subject's boundary) when given. */
const handedRowsOf = (
  db: Database,
  assignment: string,
  { after, events }: { after: number; events: "any" | "read" | "consumed" }
): HandedRow[] =>
  db
    .query<
      { at: string; entry: number; record: string },
      [string, number, string, string]
    >(
      `select h.handed_at as at, h.entry_id as entry, c.value as record from handed_work h
        join thread_entry e on e.id = h.entry_id and e.deleted_at is null
        ${handedCursorJoin()}
        where h.assignment_id = ?1 and h.rowid > ?2 and (?3 = '' or julianday(h.handed_at) >= julianday(?3))
        ${
          events === "consumed"
            ? "and exists (select 1 from event where assignment_id = ?1 and name = ?4 and event_id = json_extract(c.value, '$.ask') and consumed_at is not null)"
            : events === "read"
              ? `and exists (select 1 from event where assignment_id = ?1 and name = ?4 and event_id = json_extract(c.value, '$.ask') and (consumed_at is not null or dropped_at is not null or ${handedCountOf("event")} > 0))`
              : "and ?4 <> ''"
        }
        order by h.handed_at, h.rowid`
    )
    .all(assignment, after, requestedWorkSince() ?? "", ASK_TOLD)
    .map((r) => ({
      ...r,
      record: parseHandedRecord(r.record),
    }));

/** The handed asks of `assignment`, given to a turn or not, their result still owed or not; past `after` when given. */
export const handedAsksOf = (
  db: Database,
  assignment: string,
  after = 0
): HandedRow[] => handedRowsOf(db, assignment, { after, events: "any" });

/** Only earlier completed turns' inputs, excluding queued, dropped and in-flight asks. */
export const consumedAsksOf = (db: Database, assignment: string, after = 0) =>
  handedRowsOf(db, assignment, { after, events: "consumed" });

/** The handed asks a turn of `assignment` was given whose result is still owed. One never given to a turn goes to another worker instead. */
export const owedWorkOf = (
  db: Database,
  assignment: string,
  after = 0
): HandedRow[] =>
  handedRowsOf(db, assignment, { after, events: "read" }).filter(
    (r) => r.record.deliveredAt === undefined
  );

/**
 * Whether the failure he was told of at `told` is over for `assignment`: a turn of it ran to its end since, or he acted on
 * it. A new ask of his counts for itself (its own `failureToldAt`), never for the older ones.
 */
export const hasMovedSince = (
  db: Database,
  assignment: string,
  told: string
): boolean =>
  Date.parse(lastSweptEnd(db, assignment) ?? "") > Date.parse(told) ||
  db
    .query<Pick<SelectedEvent, "name" | "payload">, [string, string, string]>(
      `select name, payload from event where assignment_id = ?1 and julianday(received_at) > julianday(?2)
        and not (name = ?3 and event_id in (select ask from handed_work where assignment_id = ?1))`
    )
    .all(assignment, told, ASK_TOLD)
    .some(isHisOwn);

/** Every handed ask of this period whose result is still owed, on work still open: its entry, the assignment it went to, and where its result goes when not to his conversation. */
export const undeliveredWork = (
  db: Database
): { assignment: string; entry: number; reportsTo?: string }[] =>
  db
    .query<{ assignment: string; entry: number; record: string }, [string]>(
      `select h.entry_id as entry, h.assignment_id as assignment, c.value as record from handed_work h
        join thread_entry e on e.id = h.entry_id and e.deleted_at is null
        join assignment s on s.id = h.assignment_id and s.closed_at is null
        ${handedCursorJoin()}
        where ?1 = '' or julianday(h.handed_at) >= julianday(?1)
        order by h.entry_id, h.rowid`
    )
    .all(requestedWorkSince() ?? "")
    .flatMap(({ assignment, entry, record }) => {
      const { deliveredAt, reportsTo } = parseHandedRecord(record);
      return deliveredAt === undefined
        ? [
            {
              assignment,
              entry,
              ...(reportsTo === undefined ? {} : { reportsTo }),
            },
          ]
        : [];
    });

/** The finished assignments whose card is still to tell him (`HandedRecord.card`): a JSON list of ids. */
export const CARD_RESULTS_CURSOR = "card-results";

/** Each handed ask whose finished work left a card to tell him, that card not settled yet, with its assignment. */
export const cardResultsOf = (
  db: Database
): {
  assignment: string;
  card: NonNullable<HandedRecord["card"]>;
  row: HandedRow;
}[] => {
  const raw = readCursor(db, CARD_RESULTS_CURSOR);
  return raw === null
    ? []
    : parseJsonWith(raw, z.array(z.string()), CARD_RESULTS_CURSOR).flatMap(
        (assignment) =>
          owedWorkOf(db, assignment).flatMap((row) =>
            row.record.card === undefined
              ? []
              : [{ assignment, card: row.record.card, row }]
          )
      );
};

/** The handed asks of `from` whose result goes to assignment `to`, oldest first. */
export const reportingWorkOf = (
  db: Database,
  from: string,
  to: string
): HandedRow[] =>
  handedAsksOf(db, from).filter((r) => r.record.reportsTo === to);

/** Whether a result of `from` came for assignment `to` and waits to be read. */
export const hasUnreadResult = (
  db: Database,
  from: string,
  to: string
): boolean =>
  reportingWorkOf(db, from, to).some((r) => r.record.result?.readAt === null);

/** The results an assignment said it waits for (`set_assignment_wake_conditions`), under the subject it had then. */
export interface AwaitedResults {
  at: string;
  /** The assignments whose results it waits for. */
  results: string[];
  subject?: string;
}

export const awaitedResultsName = (assignment: string): string =>
  `awaited_results:${assignment}`;

export const readAwaitedResults = (
  db: Database,
  assignment: string
): AwaitedResults | undefined => {
  const raw = readCursor(db, awaitedResultsName(assignment));
  return raw === null
    ? undefined
    : parseJsonWith(raw, AwaitedResultsSchema, awaitedResultsName(assignment));
};

/** What a `work.reported` event says: whose result, of which of his asks. Facts only. */
export interface WorkReported {
  at: string;
  entry: number;
  from: string;
}

/**
 * Whether `work.reported` event `e` may wake `assignment`: only a result it said it waits for, on the subject it still
 * has (`subject`), unread and not deleted. Any other stays queued and wakes nothing.
 */
export const isAwaitedResult = (
  db: Database,
  assignment: string,
  e: Pick<SelectedEvent, "payload">,
  subject: string | undefined
): boolean => {
  const { from } = parseJsonWith(
    e.payload,
    WorkReportedSchema,
    "work.reported"
  );
  const awaited = readAwaitedResults(db, assignment);
  const since = requestedWorkSince();
  return (
    awaited !== undefined &&
    awaited.subject === subject &&
    (since === undefined || Date.parse(awaited.at) >= Date.parse(since)) &&
    awaited.results.includes(from) &&
    hasUnreadResult(db, from, assignment)
  );
};
