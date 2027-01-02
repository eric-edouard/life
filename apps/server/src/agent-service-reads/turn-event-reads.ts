import type { Database } from "bun:sqlite";

import { MAIN_QUESTION } from "../events/events";
import type { TurnRow } from "./agent-service-read";
import { AGENT_SERVICE_RUN } from "./agent-service-read";

// Read-only queries over agent turns, `turn_input` ledgers, and queued `event` rows.

/** A queued event's row: not yet consumed or dropped. */
export interface EventRow {
  event_id: string;
  name: string;
  payload: string;
  received_at: string;
}

/** An exact assignment-scoped event row frozen at selection and revalidated before dispatch. */
export interface SelectedEvent {
  assignmentId: string;
  eventId: string;
  name: string;
  payload: string;
  receivedAt: string;
  rowid: number;
}

/** A main session turn's cause: his words through Ask Life. */
export const MAIN_ASK = "main_ask";

/** A post-update read-only turn's cause: a verified Life host update (`host_updated:<from>><to>`). */
export const HOST_UPDATED_CAUSE = "host_updated";

/** The turns that answer his own words (his ask of the main session, his question to a worker through it): the spending stop never stops them nor counts them. */
export const HIS_ASK_CAUSES = [MAIN_ASK, MAIN_QUESTION];

/** A wake that asks him about a piece of work at its spending stop. */
export const SPENDING_STOP = "spending_stop";

/** Whether turn `turnId` is still open (`ended_at is null`). */
export const isOpenTurnById = (db: Database, turnId: number): boolean =>
  db
    .query<{ id: number }, [number]>(
      "select id from turn where id = ? and ended_at is null"
    )
    .get(turnId) !== null;

/** An assignment's newest begun session ref, if any. */
export const previousWorkerSessionOf = (db: Database, id: string) =>
  db
    .query<{ session: string | null }, [string]>(
      `select session from turn where assignment_id = ? and begun_at is not null and ${AGENT_SERVICE_RUN} order by id desc limit 1`
    )
    .get(id)?.session;

/** An assignment's last turns, newest first: enough for its last one and a run of failures. */
export const lastTurns = (db: Database, id: string, n = 4) =>
  db
    .query<TurnRow, [string, number]>(
      `select * from turn where assignment_id = ? and ${AGENT_SERVICE_RUN} order by id desc limit ?`
    )
    .all(id, n);

/**
 * When assignment `id`'s last turn before turn `before` (any, when none) that ran to its end ended: a turn cut by a
 * restart or failed saw nothing through, so what it was shown is new again (the deadline sweep's since-line, his marks).
 */
export const lastSweptEnd = (db: Database, id: string, before?: number) =>
  db
    .query<{ ended_at: string }, [string, number]>(
      "select ended_at from turn where assignment_id = ? and id < ? and ended_at is not null and coalesce(outcome, '') not in ('cut', 'failed') order by id desc limit 1"
    )
    .get(id, before ?? Number.MAX_SAFE_INTEGER)?.ended_at;

/** An assignment's queued events, oldest first. */
export const queuedEvents = (db: Database, id: string) =>
  db
    .query<EventRow, [string]>(
      "select event_id, name, payload, received_at from event where assignment_id = ? and consumed_at is null and dropped_at is null order by rowid"
    )
    .all(id);

/** Freezes the exact queued event rows currently pending for `assignmentId`, oldest first. */
export const selectQueuedEvents = (
  db: Database,
  assignmentId: string
): SelectedEvent[] =>
  db
    .query<EventRow & { rowid: number }, [string]>(
      "select rowid, event_id, name, payload, received_at from event where assignment_id = ? and consumed_at is null and dropped_at is null order by rowid"
    )
    .all(assignmentId)
    .map((r) => ({
      assignmentId,
      eventId: r.event_id,
      name: r.name,
      payload: r.payload,
      receivedAt: r.received_at,
      rowid: r.rowid,
    }));

/** The matter steps assignment `id` was shown, by records and packets of its turns that ended unfailed (`turn_input`). */
export const handedSteps = (db: Database, id: string) =>
  new Set(
    db
      .query<{ ref: string }, [string]>(
        "select i.ref from turn_input i join turn t on t.id = i.turn_id where t.assignment_id = ? and i.source = 'step' and i.applied_at is not null"
      )
      .all(id)
      .map((r) => r.ref)
  );

/** An event's ref in the turn-input ledger, of event row alias `e`: its id and when it came (a given-back one comes again anew). */
export const eventRefOf = (e: string) =>
  `${e}.event_id || '@' || ${e}.received_at`;

/** Every `turn_input` event row for `turnId` on `assignmentId`, left-joined with its stored `event` row (`name`/`payload` null when missing). */
export const turnInputEventsOf = (
  db: Database,
  assignmentId: string,
  turnId: number
): { name: string | null; payload: string | null; ref: string }[] =>
  db
    .query<
      { name: string | null; payload: string | null; ref: string },
      [string, number]
    >(
      `select i.ref, e.name, e.payload
       from turn_input i
       left join event e
         on e.assignment_id = ?1 and ${eventRefOf("e")} = i.ref
       where i.turn_id = ?2 and i.source = 'event'`
    )
    .all(assignmentId, turnId);

/** Whether turn `id` was handed any event (`turn_input`): its wake was not its own time alone. */
export const hasEventInput = (db: Database, id: number) =>
  db
    .query(
      "select 1 from turn_input where turn_id = ? and source = 'event' limit 1"
    )
    .get(id) !== null;

/** How many turns event row alias `e` was handed (`turn_input`), as SQL; `triesOnly` leaves out the turns cut (`cut`), which never failed on it. */
export const handedCountOf = (e: string, triesOnly = false) =>
  `(select count(*) from turn_input i join turn t on t.id = i.turn_id where i.source = 'event' and i.ref = ${eventRefOf(e)} and t.assignment_id = ${e}.assignment_id${triesOnly ? " and t.outcome is not 'cut'" : ""})`;

/** Whether any of `rowids` is still queued (`consumed_at is null and dropped_at is null`) and never handed to a turn. */
export const hasUnhandedEvent = (
  db: Database,
  rowids: readonly number[]
): boolean =>
  rowids.length > 0 &&
  db
    .query(
      `select 1 from event where rowid in (select value from json_each(?)) and consumed_at is null and dropped_at is null and ${handedCountOf("event")} = 0`
    )
    .get(JSON.stringify(rowids)) !== null;
