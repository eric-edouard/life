import type { Database } from "bun:sqlite";

import {
  agentOf,
  assignmentOf,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import type {
  HandedRecord,
  HandedRow,
} from "../../agent-service-reads/handed-work-reads";
import {
  awaitedResultsName,
  handedRecordName,
  hasUnreadResult,
  owedWorkOf,
  readAwaitedResults,
  reportingWorkOf,
} from "../../agent-service-reads/handed-work-reads";
import { currentSubjectOf } from "../../agent-service-reads/requested-work";
import { clock } from "../../core/clock";
import { WORK_REPORTED } from "../../events/events";
import { queue, runWrite, saveCursor } from "./agent-service-writes";
import { oweThreadPush } from "./thread-push-queue";
import { insertLateReplyEntry } from "./thread-writes";

// The result owed on work handed on from his thread: delivered once, to the conversation it came from or to the one
// assignment responsible for the whole. Each write runs in its caller's transaction.

const saveRecord = (
  db: Database,
  entry: number,
  assignment: string,
  record: HandedRecord
): void => {
  saveCursor(db, handedRecordName(entry, assignment), JSON.stringify(record));
};

/** Whether assignment `id` can still take a result: open, its agent active. */
const isTaking = (db: Database, id: string): boolean => {
  const s = assignmentOf(db, id);
  return s?.closed_at === null && agentOf(db, s.agent_id)?.status === "active";
};

const owedNow = (db: Database, assignment: string): HandedRow[] =>
  owedWorkOf(db, assignment, currentSubjectOf(db, assignment)?.handed);

/** Opens the record of his ask `ask` of entry `entry` handed to `assignment`, once. */
export const openHandedRecord = (
  db: Database,
  entry: number,
  assignment: string,
  record: Pick<HandedRecord, "ask" | "reportsTo">
): void => {
  if (readCursor(db, handedRecordName(entry, assignment)) === null) {
    saveRecord(db, entry, assignment, record);
  }
};

/** Where a result went: the assignments that answer for the whole, the reply in his conversation, or both. */
export interface DeliveredTo {
  assignments: string[];
  reply?: number;
}

/**
 * Delivers `result` for every handed ask `assignment` still owes, once to each place it is owed: to every assignment
 * one reports to while that one can take it, and for the rest as one reply following the first of them, with a
 * notification owed. `isCardStanding`, a card of its own already tells him, so nothing is added to his thread.
 * Undefined when nothing was owed or written.
 */
export function deliverHandedWork(
  db: Database,
  assignment: string,
  {
    isFailure,
    refs,
    text,
  }: { isFailure: boolean; refs: readonly string[]; text: string },
  isCardStanding = false
): DeliveredTo | undefined {
  const at = clock().toISOString();
  const toHim: HandedRow[] = [];
  const toAssignments = new Map<string, HandedRow[]>();
  for (const row of owedNow(db, assignment)) {
    const to = row.record.reportsTo;
    if (to !== undefined && isTaking(db, to)) {
      toAssignments.set(to, [...(toAssignments.get(to) ?? []), row]);
    } else {
      toHim.push(row);
    }
  }
  for (const [to, rows] of toAssignments) {
    for (const { entry, record } of rows) {
      saveRecord(db, entry, assignment, {
        ...record,
        deliveredAt: at,
        result: { at, isFailure, readAt: null, text },
      });
    }
    const last = rows.at(-1);
    queue(db, WORK_REPORTED, [
      {
        assignment: to,
        eventId: `result:${last?.record.ask}:${assignment}`,
        payload: { at, entry: last?.entry, from: assignment },
      },
    ]);
  }
  const [first] = toHim;
  const reply =
    first === undefined || isCardStanding
      ? null
      : insertLateReplyEntry(db, {
          answer: text,
          assignmentId: assignment,
          at,
          follows: first.entry,
          refs,
        });
  if (reply !== null) {
    for (const { entry, record } of toHim) {
      saveRecord(db, entry, assignment, { ...record, deliveredAt: at });
    }
    oweThreadPush(
      db,
      isFailure ? "thread.failed" : "thread.answered",
      reply,
      clock()
    );
  }
  const assignments = [...toAssignments.keys()];
  return assignments.length === 0 && reply === null
    ? undefined
    : { assignments, ...(reply !== null && { reply }) };
}

/** A result as the assignment it reports to reads it. */
export interface TakenResult {
  entry: number;
  isFailure: boolean;
  text: string;
}

/**
 * The results of `from` assignment `to` has not read, oldest first, marked read; with none unread, the last one it read.
 * One result given for several asks comes once. Empty when none came.
 */
export function takeHandedResults(
  db: Database,
  to: string,
  from: string
): TakenResult[] {
  const came = reportingWorkOf(db, from, to).flatMap(({ entry, record }) =>
    record.result ? [{ entry, record, result: record.result }] : []
  );
  const unread = came.filter((r) => r.result.readAt === null);
  const readAt = clock().toISOString();
  for (const { entry, record, result } of unread) {
    saveRecord(db, entry, from, { ...record, result: { ...result, readAt } });
  }
  const taken = new Map<string, TakenResult>();
  const given = unread.length > 0 ? unread : came.slice(-1);
  for (const { entry, result } of given) {
    const { at, isFailure, text } = result;
    taken.set(at, { entry, isFailure, text });
  }
  return [...taken.values()];
}

/** Replaces the results assignment `id` waits for with those of `from`, each already known to report to it; those of them that came and are unread. */
export function awaitResults(
  db: Database,
  id: string,
  from: readonly string[]
): string[] {
  saveCursor(
    db,
    awaitedResultsName(id),
    from.length === 0
      ? null
      : JSON.stringify({
          at: clock().toISOString(),
          results: from,
          subject: currentSubjectOf(db, id)?.ref,
        })
  );
  return from.filter((f) => hasUnreadResult(db, f, id));
}

/** Moves his ask of entry `entry` from `from`, which closed without reading it, to `to`: the result is owed there now. */
export function moveHandedWork(
  db: Database,
  entry: number,
  from: string,
  to: string
): void {
  const raw = readCursor(db, handedRecordName(entry, from));
  if (raw === null || from === to) {
    return;
  }
  const record = JSON.parse(raw) as HandedRecord;
  runWrite(
    db,
    "update or ignore handed_work set assignment_id = ? where entry_id = ? and assignment_id = ?",
    [to, entry, from]
  );
  saveCursor(db, handedRecordName(entry, from), null);
  openHandedRecord(db, entry, to, record);
  const waiter = record.reportsTo;
  const awaited =
    waiter === undefined ? undefined : readAwaitedResults(db, waiter);
  if (waiter !== undefined && awaited !== undefined) {
    saveCursor(
      db,
      awaitedResultsName(waiter),
      JSON.stringify({
        ...awaited,
        results: awaited.results.map((r) => (r === from ? to : r)),
      })
    );
  }
}
