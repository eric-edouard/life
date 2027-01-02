import type { Database } from "bun:sqlite";

import { z } from "zod";

import { parseJsonWith } from "../core/json";
import {
  initiativeSince,
  isAgentRepliesOn,
  ownerWorkSince,
  requestedWorkSince,
  settings,
} from "../core/settings";
import { MAIN_QUESTION, WORK_REPORTED } from "../events/events";
import { refKeyOf } from "../memory/corrections/deletions";
import {
  isStandingAskOf,
  readIsOwnerHolding,
} from "../memory/matters/matter-direct";
import { isEligibleForMatterReview } from "../memory/matters/matter-events";
import {
  readMatterById,
  readMergedInto,
} from "../memory/matters/matter-index-reads";
import { isReplyMatterKeyOf } from "../memory/replies/reply-matter";
import type { AssignmentRow, TurnRow } from "./agent-service-read";
import {
  agentOf,
  assignmentOf,
  openAssignments,
  readCursor,
} from "./agent-service-read";
import { isAwaitedResult } from "./handed-work-reads";
import { moveOn } from "./move-read";
import type { EventRow, SelectedEvent } from "./turn-event-reads";
import { eventRefOf, selectQueuedEvents } from "./turn-event-reads";
import {
  cardTimeOf,
  isHisCardAnswer,
  isHisOwn,
  MATTER_WOKE_EVENT,
  PEER_REPLY_EVENT,
  wakePolicyOf,
} from "./wake-policy";

const SubjectBoundary = z.object({
  event: z.number(),
  handed: z.number(),
  ref: z.string(),
  turn: z.number(),
});
type SubjectBoundary = z.infer<typeof SubjectBoundary>;

/** The facts `wakeTimeOf` reads of an event's payload; a field of another shape is another event's. */
const OwnerAction = z
  .object({
    at: z.string().optional().catch(undefined),
    subject: z.string().nullish().catch(undefined),
    subjectRef: z.string().optional().catch(undefined),
  })
  .nullish();

/** The facts a queued `matter.woke` keeps for `isStandingAskOf`. */
const WokenFor = z.object({
  matter: z.string(),
  source: z
    .object({
      at: z.string(),
      channel: z.string().optional(),
      chat: z.string().optional(),
      sender: z.string().optional(),
      sourceRef: z.string().optional(),
    })
    .optional(),
  why: z.string(),
});

// The service can have queued work, overdue deadlines and unpolled answers at activation.
// A poll timestamp proves receipt only. His action has its own timestamp in the payload.
const wakeTimeOf = (
  e: SelectedEvent,
  subject: AssignmentRow["matter_id"],
  subjectRef?: string
): { ownerAt?: string; seenAt?: string } => {
  const { actedAt } = wakePolicyOf(e.name);
  if (actedAt === "received") return { ownerAt: e.receivedAt };
  if (actedAt === "answer" || actedAt === "revision") {
    // A card without dated evidence cannot become fresh at poll time.
    return cardTimeOf(e.name, e.payload) ?? { ownerAt: "" };
  }
  if (actedAt === undefined) return {};
  const p = parseJsonWith(e.payload, OwnerAction, e.name);
  const matches =
    actedAt === "subject"
      ? p?.subject === subject
      : p?.subjectRef === subjectRef;
  return { ownerAt: matches ? (p?.at ?? "") : "" };
};

const readBoundary = (
  db: Database,
  assignment: string
): SubjectBoundary | undefined => {
  const cursor = readCursor(db, subjectCursorOf(assignment));
  return cursor !== null && cursor.length > 0
    ? parseJsonWith(cursor, SubjectBoundary, "subject cursor")
    : undefined;
};

const initiativeEvents = (
  db: Database,
  s: AssignmentRow,
  events: SelectedEvent[]
): SelectedEvent[] => {
  const period = settings().agentService?.initiative;
  if (!period || s.reminder_id !== null) {
    return events;
  }
  const cutoff = Date.parse(period.since);
  const boundary = readBoundary(db, s.id);
  return events.filter((e) => {
    const { ownerAt, seenAt } = wakeTimeOf(e, s.matter_id, boundary?.ref);
    if (ownerAt !== undefined)
      return Date.parse(ownerAt) >= Date.parse(period.requestedSince);
    if (seenAt !== undefined) return Date.parse(seenAt) >= cutoff;
    if (wakePolicyOf(e.name).isSettledAt) {
      return (
        Date.parse(
          parseJsonWith(e.payload, z.object({ at: z.string() }), e.name).at
        ) >= cutoff
      );
    }
    return Date.parse(e.receivedAt) >= cutoff;
  });
};

/** A re-point keeps the assignment. Record both ledger positions in the same
 * transaction, so even a return to the original matter starts with fresh work. */
export const subjectCursorOf = (assignment: string): string =>
  `subject:${assignment}`;

export const subjectBoundaryOf = (db: Database, ref: string): SubjectBoundary =>
  db
    .query<SubjectBoundary, [string]>(
      "select ? as ref, coalesce((select max(id) from turn), 0) as turn, coalesce((select max(rowid) from event), 0) as event, coalesce((select max(rowid) from handed_work), 0) as handed"
    )
    .get(ref) ?? { ref, turn: 0, event: 0, handed: 0 };

/** A handoff is written in the ledger before intake can give it an event row. */
export const currentSubjectOf = (
  db: Database,
  assignment: string
): SubjectBoundary | undefined =>
  ownerWorkSince() === undefined ? undefined : readBoundary(db, assignment);

/** Has a turn actually begun on the assignment's current subject? */
export const hasBegunOnSubject = (db: Database, s: AssignmentRow): boolean =>
  Boolean(
    db
      .query(
        "select 1 from turn where assignment_id = ? and matter_id is ? and id > ? and begun_at is not null limit 1"
      )
      .get(s.id, s.matter_id, currentSubjectOf(db, s.id)?.turn ?? 0)
  );

/** A turn already running when he changed the subject loses access to the new work,
 * even when the assignment has since returned to its earlier matter. */
export const hasSubjectChanged = (db: Database, turn: TurnRow): boolean =>
  requestedWorkSince() !== undefined &&
  turn.id <= (readBoundary(db, turn.assignment_id)?.turn ?? 0);

/** The first explicit wait established during this period on this subject. A move, a default
 * wait and a start on a different subject never authorize a backlog sweep. */
export const requestedWaitSince = (
  db: Database,
  s: AssignmentRow,
  since: string
): string | undefined => {
  // His words set the reminder: its wait is his ask from its start.
  if (s.reminder_id !== null) {
    return s.opened_at;
  }
  if (s.wait_is_default) {
    return undefined;
  }
  const wait = db
    .query<
      Pick<TurnRow, "started_at">,
      [string, string | null, string, number]
    >(
      "select started_at from turn where assignment_id = ? and matter_id is ? and julianday(started_at) >= julianday(?) and id > ? and outcome = 'waited' and heard_at is not null and begun_at is not null order by id limit 1"
    )
    .get(s.id, s.matter_id, since, readBoundary(db, s.id)?.turn ?? 0);
  return wait?.started_at;
};

/** Old waits and their standing filters stay dormant until the first requested wait replaces them. */
export const hasCurrentWait = (db: Database, s: AssignmentRow): boolean => {
  const since = requestedWorkSince();
  return since === undefined || requestedWaitSince(db, s, since) !== undefined;
};

/** Hide inherited filters from both the packet and unread-channel warnings without updating the store. */
export const assignmentForTurn = (
  db: Database,
  s: AssignmentRow
): AssignmentRow => {
  const current = { ...s };
  if (requestedWorkSince() !== undefined && readBoundary(db, s.id)) {
    current.said = "";
  }
  if (!hasCurrentWait(db, s)) {
    current.wait_until = null;
    current.wait_events = "[]";
  }
  return current;
};

/** Only an explicit wait can compete for a match. Bound the poll by the new work's actual start. */
export const listeningAssignments = (db: Database): AssignmentRow[] => {
  const since = requestedWorkSince();
  const open = openAssignments(db);
  if (since === undefined) {
    const start = initiativeSince();
    if (start !== undefined) {
      for (const s of open) {
        if (
          s.reminder_id === null &&
          Date.parse(s.opened_at) < Date.parse(start)
        ) {
          s.opened_at = start;
        }
      }
    }
    return open;
  }
  return open.flatMap((s) => {
    const start = requestedWaitSince(db, s, since);
    if (start === undefined) {
      return [];
    }
    // These rows are local to this poll. No stored opening time changes.
    s.opened_at = start;
    return [s];
  });
};

/** Registration and its original assignment are inserted together. Later handoffs never inherit that task. */
export const isRegistrationAssignment = (
  db: Database,
  agent: string,
  assignment?: string
): boolean =>
  assignment !== undefined &&
  !readBoundary(db, assignment) &&
  db
    .query<{ id: string }, [string]>(
      "select id from assignment where agent_id = ? order by rowid limit 1"
    )
    .get(agent)?.id === assignment;

/** Work claimed on a matter he asked for: the matter is his ask, so the assignment holds no words of his (`said`). */
const isAskedMatterOf = (s: AssignmentRow): boolean => {
  const origin =
    s.matter_id === null ? undefined : readMatterById(s.matter_id)?.origin;
  return origin !== undefined && origin !== "inferred";
};

export const isPendingOwnerStart = (
  db: Database,
  s: AssignmentRow,
  cutoff: number
): boolean =>
  !readBoundary(db, s.id) &&
  s.opened_by === "owner" &&
  Date.parse(s.opened_at) >= cutoff &&
  (s.said !== null ||
    isAskedMatterOf(s) ||
    (s.matter_id === null &&
      isRegistrationAssignment(db, s.agent_id, s.id) &&
      agentOf(db, s.agent_id)?.role === null &&
      Date.parse(agentOf(db, s.agent_id)?.created_at ?? "") >= cutoff)) &&
  db
    .query<unknown, [string]>(
      "select 1 from turn where assignment_id = ? and begun_at is not null limit 1"
    )
    .get(s.id) === null;

/**
 * An assignment the agent service opened on a reply matter while his "Draft my replies" is on: his standing ask, so it
 * counts as asked work under requests-only, while staying inferred (no `said`, the trust boundary still applies).
 */
const isStandingReplyAskOf = (s: AssignmentRow): boolean =>
  s.opened_by === "agent_service" &&
  s.matter_id !== null &&
  isAgentRepliesOn() &&
  isReplyMatterKeyOf(readMatterById(s.matter_id)?.matterKey);

/**
 * Whether queued event `e` is his standing ask on `s`'s matter (`isStandingAskOf`), read against his instructions as they
 * stand now. One queued before its sender was stamped is none.
 */
export const isStandingAskEvent = (
  s: Pick<AssignmentRow, "matter_id">,
  e: Pick<EventRow, "name" | "payload">
): boolean => {
  if (e.name !== MATTER_WOKE_EVENT || s.matter_id === null) {
    return false;
  }
  const w = parseJsonWith(e.payload, WokenFor, e.name);
  if (w.source?.sender === undefined) {
    return false;
  }
  const matterNow = readMergedInto();
  const id = matterNow(s.matter_id);
  const matter = matterNow(w.matter) === id ? readMatterById(id) : undefined;
  return Boolean(matter && isStandingAskOf(matter, w));
};

/**
 * How his standing asks bear on assignment `s`: `inForce`, one that still holds brought it a message of its matter; `ended`,
 * the ones that brought it any in this requests-only period have since been withdrawn or deleted; none, no such ask.
 */
export const readStandingAskOf = (
  db: Database,
  s: Pick<AssignmentRow, "id" | "matter_id">,
  through?: string
): "ended" | "inForce" | undefined => {
  const requested = requestedWorkSince();
  const matterNow = readMergedInto();
  let isEnded = false;
  const rows = db
    .query<
      Pick<EventRow, "name" | "payload" | "received_at">,
      [string, string]
    >(
      "select name, payload, received_at from event where assignment_id = ? and name = ? order by rowid desc"
    )
    .all(s.id, MATTER_WOKE_EVENT);
  for (const e of rows) {
    if (through !== undefined && e.received_at > through) continue;
    if (isStandingAskEvent(s, e)) {
      return "inForce";
    }
    const w = parseJsonWith(e.payload, WokenFor, e.name);
    isEnded ||=
      requested !== undefined &&
      s.matter_id !== null &&
      w.why === "news" &&
      w.source?.sender !== undefined &&
      Date.parse(w.source.at) >= Date.parse(requested) &&
      matterNow(w.matter) === matterNow(s.matter_id);
  }
  return isEnded ? "ended" : undefined;
};

/**
 * The events assignment `s`'s begun turns were handed, one list a turn, newest first. A settled event carries its turn's end
 * (`closeTurn`); one still pending goes by the last turn it was handed to, a running one the newest.
 */
export const readHandedByTurn = (
  db: Database,
  s: Pick<AssignmentRow, "id">
): Pick<EventRow, "name" | "payload">[][] => {
  const rows = db
    .query<Pick<EventRow, "name" | "payload"> & { read: string }, [string]>(
      `select * from (
         select e.name, e.payload, coalesce(e.consumed_at, e.dropped_at, (
           select max(coalesce(t.ended_at, '~')) from turn t join turn_input i on i.turn_id = t.id
           where t.assignment_id = e.assignment_id and t.begun_at is not null and i.source = 'event' and i.ref = ${eventRefOf("e")}
         )) as read
         from event e where e.assignment_id = ?
       ) where read is not null order by read desc`
    )
    .all(s.id);
  return [...Map.groupBy(rows, (r) => r.read).values()];
};

/** The events turn `turn` of `assignment` was handed, begun or not; read before it closes (`closeTurn` drops an unbegun turn's). */
export const readHandedToTurn = (
  db: Database,
  turn: number,
  assignment: string
) =>
  db
    .query<Pick<EventRow, "name" | "payload">, [string, number]>(
      `select e.name, e.payload from event e where e.assignment_id = ? and ${eventRefOf("e")} in (select ref from turn_input where turn_id = ? and source = 'event')`
    )
    .all(assignment, turn);

/** The message or turn a `matter.woke` tells of, one key however it reached the matter (its watch, or the observer's news). */
const wokenKeyOf = (e: SelectedEvent): string =>
  refKeyOf(
    parseJsonWith(e.payload, WokenFor, e.name).source?.sourceRef ?? e.eventId
  );

/** Admission for both the first selection and the recheck at claim, and for in-turn steering. */
export const requestedWakeOf = (
  db: Database,
  s: AssignmentRow
): { events: SelectedEvent[]; allowClock: boolean } => {
  const since = requestedWorkSince();
  const isWanted = (e: SelectedEvent): boolean =>
    e.name !== WORK_REPORTED ||
    isAwaitedResult(db, s.id, e, currentSubjectOf(db, s.id)?.ref);
  const events = selectQueuedEvents(db, s.id).filter(isWanted);
  if (since === undefined) {
    return { events: initiativeEvents(db, s, events), allowClock: true };
  }
  const wait = requestedWaitSince(db, s, since);
  const cutoff = Date.parse(since);
  const boundary = readBoundary(db, s.id);
  const isFirst =
    isPendingOwnerStart(db, s, cutoff) ||
    (!boundary &&
      Date.parse(s.opened_at) >= cutoff &&
      isStandingReplyAskOf(s) &&
      db
        .query<unknown, [string]>(
          "select 1 from turn where assignment_id = ? and begun_at is not null limit 1"
        )
        .get(s.id) === null);
  // A standing ask brings along its message's other wake, heard by a wait that no longer holds: one turn reads both.
  const isAsked = (e: SelectedEvent): boolean =>
    e.name === MATTER_WOKE_EVENT &&
    events.some(
      (x) =>
        x.name === MATTER_WOKE_EVENT &&
        wokenKeyOf(x) === wokenKeyOf(e) &&
        isStandingAskEvent(s, x)
    );
  // Draft my replies covers any new message in the chat since requests-only began, even after a turn set no wait.
  const isReplyWake = (e: SelectedEvent): boolean => {
    if (boundary || e.name !== MATTER_WOKE_EVENT || !isStandingReplyAskOf(s)) {
      return false;
    }
    const w = parseJsonWith(e.payload, WokenFor, e.name);
    return Date.parse(w.source?.at ?? e.receivedAt) >= cutoff;
  };
  return {
    allowClock: wait !== undefined || isFirst,
    events: events.filter((e) => {
      // Cards stay with their own immutable matter assignment. A reply already
      // polled before a change of focus is just as deliberate as one polled later.
      if (boundary && e.rowid <= boundary.event && !isHisCardAnswer(e)) {
        return false;
      }
      if (e.name === WORK_REPORTED || e.name === PEER_REPLY_EVENT) {
        // Named by the wait itself (`isAwaitedResult`) or a correlated reply to this assignment's own `ask_peer_life`.
        return Date.parse(e.receivedAt) >= cutoff;
      }
      const { ownerAt, seenAt } = wakeTimeOf(e, s.matter_id, boundary?.ref);
      if (ownerAt !== undefined) return Date.parse(ownerAt) >= cutoff;
      if (seenAt !== undefined)
        return wait !== undefined && Date.parse(seenAt) >= Date.parse(wait);
      return (
        (wait !== undefined && Date.parse(e.receivedAt) >= Date.parse(wait)) ||
        (isFirst &&
          e.name === MATTER_WOKE_EVENT &&
          Date.parse(e.receivedAt) >= cutoff) ||
        isReplyWake(e) ||
        isAsked(e)
      );
    }),
  };
};

/**
 * Whether assignment `s` belongs to the active requests-only period (`since`) rather than pre-period suspended work.
 * Uses the canonical requested-work predicates: current explicit wait, pending owner start, in-period standing reply
 * ask, standing `direct` ask, committed in-period handover, pending requested wake, or a begun turn on this subject
 * at or after `since`.
 */
export const isRequestedAssignment = (
  db: Database,
  s: AssignmentRow,
  since = requestedWorkSince()
): boolean => {
  if (since === undefined) {
    return true;
  }
  if (requestedWaitSince(db, s, since) !== undefined) {
    return true;
  }
  const cutoff = Date.parse(since);
  if (isPendingOwnerStart(db, s, cutoff)) {
    return true;
  }
  if (
    !readBoundary(db, s.id) &&
    Date.parse(s.opened_at) >= cutoff &&
    isStandingReplyAskOf(s)
  ) {
    return true;
  }
  if (readStandingAskOf(db, s) !== undefined) {
    return true;
  }
  const m = moveOn(db, s);
  if (
    m?.moved_at !== null &&
    m?.moved_at !== undefined &&
    m.assignment_id === s.id &&
    m.to_agent === s.agent_id &&
    Date.parse(m.asked_at) >= cutoff
  ) {
    return true;
  }
  const wake = requestedWakeOf(db, s);
  if (wake.allowClock || wake.events.length > 0) {
    return true;
  }
  const boundary = readBoundary(db, s.id)?.turn ?? 0;
  return (
    db
      .query<{ ok: number }, [string, string | null, string, number]>(
        "select 1 as ok from turn where assignment_id = ? and matter_id is ? and julianday(started_at) >= julianday(?) and id > ? and begun_at is not null limit 1"
      )
      .get(s.id, s.matter_id, since, boundary) !== null
  );
};

/** A profile can host several assignments, but its current conversation belongs to just one.
 * The pending claim already has the session ref. Require earlier evidence, all on this subject. */
export const canResumeWork = (
  db: Database,
  s: AssignmentRow,
  session: string,
  turn: number
): boolean => {
  const since = requestedWorkSince();
  const previous = db
    .query<
      Pick<TurnRow, "id" | "assignment_id" | "matter_id" | "started_at">,
      [string, number]
    >(
      "select id, assignment_id, matter_id, started_at from turn where session = ? and id < ? and begun_at is not null order by id limit 1"
    )
    .get(session, turn);
  if (since === undefined) {
    return (
      previous?.assignment_id === s.id &&
      previous.matter_id === s.matter_id &&
      db
        .query<unknown, [string, number, string, string | null]>(
          "select 1 from turn where session = ? and id < ? and begun_at is not null and (assignment_id <> ? or matter_id is not ?) limit 1"
        )
        .get(session, turn, s.id, s.matter_id) === null
    );
  }
  return (
    previous?.assignment_id === s.id &&
    previous.matter_id === s.matter_id &&
    previous.id > (readBoundary(db, s.id)?.turn ?? 0) &&
    Date.parse(previous.started_at) >= Date.parse(since) &&
    db
      .query<unknown, [string, number, string, string | null]>(
        "select 1 from turn where session = ? and id < ? and (assignment_id <> ? or matter_id is not ?) limit 1"
      )
      .get(session, turn, s.id, s.matter_id) === null
  );
};

/** The events that may wake an agent on a matter: all, or on one he holds (`control: "owner"`) his own alone (`isHisOwn`); the rest stay queued until his hand-back. Pure. */
export const wakingEventsOf = <E extends Pick<EventRow, "name" | "payload">>(
  events: E[],
  isOwnerHolding: boolean
): E[] => (isOwnerHolding ? events.filter(isHisOwn) : events);

/**
 * Whether an assignment waits on him (#2302): its matter is his (`readIsOwnerHolding`). Then only his own words or
 * answer wake it. His words asking Life to leave a matter alone reach its agent as his standing instructions.
 */
export type IsHeld = (
  s: Pick<AssignmentRow, "matter_id" | "opened_by">
) => boolean;

/** `IsHeld` as read now, once a tick or health read. */
export function readIsHeld(): IsHeld {
  const isOwnerHolding = readIsOwnerHolding();
  return (s) => isOwnerHolding(s.matter_id);
}

/** Whether matter `matterId` (resolving merges via `matterNow`) is closed or merged and no longer eligible for review. */
export const isClosedMatter = (
  matterId: string,
  matterNow: (id: string) => string = readMergedInto()
): boolean => {
  const matter = readMatterById(matterNow(matterId));
  return matter ? !isEligibleForMatterReview(matter) : false;
};

/** Whether assignment `s` points at a closed or merged matter (`isClosedMatter`). */
export const isClosedSubject = (
  s: Pick<AssignmentRow, "matter_id">,
  matterNow?: (id: string) => string
): boolean =>
  typeof s.matter_id === "string" && isClosedMatter(s.matter_id, matterNow);

/** Visible `main_question` ids for assignment `assignmentId` under requests-only mode (undefined when unrestricted). */
export const visibleMainQuestionIdsOf = (
  db: Database,
  assignmentId: string
): string[] | undefined => {
  if (ownerWorkSince() === undefined) {
    return undefined;
  }
  const s = assignmentOf(db, assignmentId);
  return s
    ? requestedWakeOf(db, s)
        .events.filter((e) => e.name === MAIN_QUESTION)
        .map((e) => e.eventId)
    : [];
};

/** Whether open assignment `s` holds an unread, unsettled visible `main_question` row. Pure read. */
export function hasUnreadMainQuestion(db: Database, s: { id: string }) {
  const visible = visibleMainQuestionIdsOf(db, s.id);
  return Boolean(
    db
      .query(
        `select 1 from main_question mq
         where mq.assignment_id = ?1 and mq.read_at is null
         and (?2 = '' or mq.id in (select value from json_each(nullif(?2, ''))))
         and not exists (select 1 from assignment s where s.id = mq.assignment_id and s.closed_at is not null)
         and not exists (select 1 from event e where e.assignment_id = mq.assignment_id and e.event_id = mq.id and (e.consumed_at is not null or e.dropped_at is not null))
         and not exists (select 1 from turn t where (?3 = '' or julianday(mq.asked_at) >= julianday(?3)) and t.assignment_id = mq.assignment_id and t.started_at >= mq.asked_at and t.begun_at is not null and t.ended_at is not null and (t.outcome is null or t.outcome not in ('cut', 'failed')))`
      )
      .get(
        s.id,
        visible === undefined ? "" : JSON.stringify(visible),
        requestedWorkSince() ?? ""
      )
  );
}
