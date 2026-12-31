import type { Database } from "bun:sqlite";

import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  handedCountOf,
} from "../../agent-service-reads/agent-service-read";
import type {
  HandedRecord,
  HandedRow,
} from "../../agent-service-reads/handed-work-reads";
import {
  awaitedResultsName,
  CARD_RESULTS_CURSOR,
  cardResultsOf,
  handedAsksOf,
  handedRecordName,
  hasMovedSince,
  hasUnreadResult,
  owedWorkOf,
  readAwaitedResults,
  reportingWorkOf,
} from "../../agent-service-reads/handed-work-reads";
import { currentSubjectOf } from "../../agent-service-reads/requested-work";
import { clock } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import type { NotificationSound } from "../../core/notification-sound";
import { ASK_TOLD, WORK_REPORTED } from "../../events/events";
import { isPending } from "../../memory/owner-requests/draft-contest";
import { readOpenSubmittedRequestsWithClosure } from "../../memory/owner-requests/submitted-requests";
import { queue, runWrite, saveCursor } from "./agent-service-writes";
import { keepEntrySound, oweThreadPush } from "./thread-push-queue";
import { insertLateReplyEntry } from "./thread-writes";

// The result owed on work handed on from his thread: delivered once, to the conversation it came from or to the one
// assignment responsible for the whole. Each write runs in its caller's transaction.

const HandedRecordSchema: z.ZodType<HandedRecord> = z.object({
  ask: z.string(),
  card: z
    .object({
      id: z.string(),
      isFailure: z.literal(true).optional(),
      isQuiet: z.literal(true).optional(),
      refs: z.array(z.string()),
      text: z.string(),
    })
    .optional(),
  deliveredAt: z.string().optional(),
  failureToldAt: z.string().optional(),
  reportsTo: z.string().optional(),
  result: z
    .object({
      at: z.string(),
      isFailure: z.boolean(),
      readAt: z.string().nullable(),
      text: z.string(),
    })
    .optional(),
  stoppedAt: z.string().optional(),
});

const parseHandedRecord = (raw: string): HandedRecord =>
  parseJsonWith(raw, HandedRecordSchema, "handed record");

const saveRecord = (
  db: Database,
  { entry, record }: Pick<HandedRow, "entry" | "record">
): void => {
  saveCursor(db, handedRecordName(entry, record.ask), JSON.stringify(record));
};

/** Whether assignment `id` can still take a result: open, its agent active. */
const isTaking = (db: Database, id: string): boolean => {
  const s = assignmentOf(db, id);
  return s?.closed_at === null && agentOf(db, s.agent_id)?.status === "active";
};

/** The asks `assignment` was given and still owes a result, on the subject it has now. */
export const owedNow = (db: Database, assignment: string): HandedRow[] =>
  owedWorkOf(db, assignment, currentSubjectOf(db, assignment)?.handed);

/**
 * What becomes of an assignment's open cards as a result of it is delivered: `stay`, one of them can bring it to him;
 * `ignored`, none does (they are withdrawn with the work, or the result is told in words whatever they hold).
 */
export type OpenCards = "ignored" | "stay";

/** `OpenCards` when assignment `s` ends: a matter's stay open, a direct task's are withdrawn (`clearEndedAssignmentWork`). */
export const openCardsAtEndOf = (
  s: Pick<AssignmentRow, "matter_id">
): OpenCards => (s.matter_id === null ? "ignored" : "stay");

/**
 * Which open card of `assignment` tells him the result of `row`: one the work itself asked since his ask, that names it,
 * else, for a result it reached, that names none (a card that names no ask never says the work stopped). Never one that
 * can't notify (`none`, or delivered silently).
 */
const cardOfResult = (
  assignment: string,
  { at, record }: HandedRow,
  isFailure: boolean
): string | undefined => {
  const own = readOpenSubmittedRequestsWithClosure().all.filter(
    (d) =>
      isPending(d) &&
      d.assignment === assignment &&
      d.push !== "none" &&
      d.delivered?.silent !== true &&
      Date.parse(d.at) >= Date.parse(at)
  );
  return (
    own.find((d) => d.answersAsk === record.ask) ??
    (isFailure ? undefined : own.find((d) => d.answersAsk === undefined))
  )?.id;
};

/** Keeps the list of ended work whose card is still to tell him, `added` to it, those settled or deleted left out. */
export const saveCardResults = (db: Database, added?: string): void => {
  const left = new Set(cardResultsOf(db).map((r) => r.assignment));
  if (added !== undefined) {
    left.add(added);
  }
  saveCursor(
    db,
    CARD_RESULTS_CURSOR,
    left.size === 0 ? null : JSON.stringify([...left])
  );
};

/** His card told him these results of `rows`: owed no more. */
export const markToldByCard = (
  db: Database,
  rows: readonly HandedRow[]
): void => {
  const deliveredAt = clock().toISOString();
  for (const { entry, record } of rows) {
    saveRecord(db, { entry, record: { ...record, deliveredAt } });
  }
};

/** Marks every handed ask of `(entry, assignment, kind)` stopped by the owner so no result is owed and the thread reads it as stopped. */
export const markHandedStopped = (
  db: Database,
  entry: number,
  assignment: string,
  kind: string
): void => {
  const at = clock().toISOString();
  const rows = db
    .query<{ ask: string; record: string | null }, [number, string, string]>(
      `select h.ask, c.value as record from handed_work h
        left join cursor c on c.name = 'work:' || h.entry_id || ':' || h.ask
        where h.entry_id = ?1 and h.assignment_id = ?2 and h.kind = ?3`
    )
    .all(entry, assignment, kind);
  for (const { ask, record } of rows) {
    const parsed: HandedRecord =
      record === null ? { ask } : parseHandedRecord(record);
    saveRecord(db, {
      entry,
      record: {
        ...parsed,
        deliveredAt: parsed.deliveredAt ?? at,
        stoppedAt: parsed.stoppedAt ?? at,
      },
    });
  }
};

/** Where a result went: the assignments that answer for the whole, the cards left to bring it, the reply in his conversation. */
export interface DeliveredTo {
  assignments: string[];
  cards: string[];
  reply?: number;
}

/**
 * Delivers `text` for every handed ask `assignment` still owes (of `asks` alone, when named), once to each place it is owed: to every assignment
 * one reports to while that one can take it, and for the rest as one reply following the first of them, with a
 * notification owed unless `isQuiet`, playing `sound` or, when `isSoundless`, nothing. `openCards`, said by every caller: when they `stay`, the result one of them brings (`cardOfResult`) stays
 * owed, with that card and the words kept, so exactly one of the two notifies him (`settleCardResults`).
 * Undefined when nothing was owed or written.
 */
export function deliverHandedWork(
  db: Database,
  assignment: string,
  {
    asks,
    includeUnstarted = false,
    isFailure,
    isQuiet = false,
    isSoundless,
    openCards,
    refs,
    sound,
    text,
  }: {
    asks?: readonly string[] | undefined;
    includeUnstarted?: boolean;
    isFailure: boolean;
    isQuiet?: boolean;
    isSoundless?: true | undefined;
    openCards: OpenCards;
    refs: readonly string[];
    sound?: NotificationSound | undefined;
    text: string;
  }
): DeliveredTo | undefined {
  const at = clock().toISOString();
  const cards = new Set<string>();
  const toHim: HandedRow[] = [];
  const toAssignments = new Map<string, HandedRow[]>();
  // Closed subjects can never wake. Mark only their unclaimed handoffs dropped so owedNow
  // includes them in this transaction and giveBack cannot put them on another worker.
  if (includeUnstarted) {
    for (const { at: handedAt, record } of handedAsksOf(
      db,
      assignment,
      currentSubjectOf(db, assignment)?.handed
    )) {
      if (record.deliveredAt === undefined) {
        // Intake may not have reached this ledger page. Leave a receipt even then.
        queue(db, ASK_TOLD, [
          {
            assignment,
            eventId: record.ask,
            payload: {
              ask: record.ask,
              at: handedAt,
              by: { to: assignment, why: "told" },
            },
          },
        ]);
        runWrite(
          db,
          `update event set dropped_at = ? where assignment_id = ? and name = ? and event_id = ? and ${handedCountOf("event")} = 0 and consumed_at is null and dropped_at is null`,
          [at, assignment, ASK_TOLD, record.ask]
        );
      }
    }
  }
  const owed = owedNow(db, assignment).filter(
    (r) => asks?.includes(r.record.ask) ?? true
  );
  for (const row of owed) {
    const to = row.record.reportsTo;
    if (to !== undefined && isTaking(db, to)) {
      toAssignments.set(to, [...(toAssignments.get(to) ?? []), row]);
      continue;
    }
    const id =
      openCards === "stay"
        ? cardOfResult(assignment, row, isFailure)
        : undefined;
    if (id === undefined) {
      toHim.push(row);
    } else {
      const card = {
        id,
        refs,
        text,
        ...(isFailure && { isFailure: true as const }),
        ...(isQuiet && { isQuiet: true as const }),
      };
      cards.add(id);
      saveRecord(db, { ...row, record: { ...row.record, card } });
      saveCardResults(db, assignment);
    }
  }
  for (const [to, rows] of toAssignments) {
    for (const { entry, record } of rows) {
      const result = { at, isFailure, readAt: null, text };
      saveRecord(db, {
        entry,
        record: { ...record, deliveredAt: at, result },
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
    first === undefined
      ? null
      : insertLateReplyEntry(db, {
          answer: text,
          assignmentId: assignment,
          at,
          follows: first.entry,
          refs,
        });
  if (reply !== null) {
    keepEntrySound(db, reply, sound);
    for (const { entry, record } of toHim) {
      saveRecord(db, { entry, record: { ...record, deliveredAt: at } });
    }
    if (!isQuiet) {
      oweThreadPush(
        db,
        isFailure ? "thread.failed" : "thread.answered",
        reply,
        clock(),
        undefined,
        { isSoundless }
      );
    }
  }
  const assignments = [...toAssignments.keys()];
  return assignments.length === 0 && cards.size === 0 && reply === null
    ? undefined
    : { assignments, cards: [...cards], ...(reply !== null && { reply }) };
}

/**
 * Posts a follow-up or recurring update to his thread on an owner-handed assignment whose initial ask was already
 * answered: requires a live (non-deleted) origin entry for the current subject, never reopens `deliveredAt`, and always
 * notifies him, playing `sound` or, when `isSoundless`, nothing. Returns the new entry id, or `null` when no live origin entry exists.
 */
export function postHandedThreadUpdate(
  db: Database,
  assignment: string,
  {
    asks,
    isSoundless,
    refs,
    sound,
    text,
  }: {
    asks?: readonly string[] | undefined;
    isSoundless?: true | undefined;
    refs: readonly string[];
    sound?: NotificationSound | undefined;
    text: string;
  }
): { reply: number } | { unknownAsk: string } | null {
  const his = handedAsksOf(
    db,
    assignment,
    currentSubjectOf(db, assignment)?.handed
  ).filter((r) => r.record.reportsTo === undefined);
  if (asks !== undefined) {
    const known = new Set(his.map((r) => r.record.ask));
    const unknown = asks.find((a) => !known.has(a));
    if (unknown !== undefined) {
      return { unknownAsk: unknown };
    }
  }
  const matching =
    asks === undefined ? his : his.filter((r) => asks.includes(r.record.ask));
  const at = clock().toISOString();
  for (let i = matching.length - 1; i >= 0; i -= 1) {
    const row = matching[i];
    if (row === undefined) {
      continue;
    }
    const reply = insertLateReplyEntry(db, {
      answer: text,
      assignmentId: assignment,
      at,
      follows: row.entry,
      refs,
    });
    if (reply !== null) {
      keepEntrySound(db, reply, sound);
      oweThreadPush(db, "thread.answered", reply, clock(), undefined, {
        isSoundless,
        unsolicited: true,
      });
      return { reply };
    }
  }
  return null;
}

/**
 * Tells him `text` in his thread, with its push: `assignment` keeps failing and stays open. News, not its result: every
 * ask of his stays owed, so its cards and its later result still reach him. Each ask keeps when he was told
 * (`failureToldAt`), so one unbroken failure is told once: again only for an ask of his not told of it yet (even one no
 * turn was given), or once the work moved since (`hasMovedSince`). An ask that reports to an assignment ends there with
 * `stopped` instead, once a turn was given it: a result is given there once, and that one goes on from it.
 * Whether any ask of his is told of it, now or before.
 */
export function tellStillFailing(
  db: Database,
  assignment: string,
  { stopped, text }: { stopped: string; text: string }
): boolean {
  const { reported = [], his = [] } = Object.groupBy(
    handedAsksOf(
      db,
      assignment,
      currentSubjectOf(db, assignment)?.handed
    ).filter((r) => r.record.deliveredAt === undefined),
    ({ record: { reportsTo } }) =>
      reportsTo !== undefined && isTaking(db, reportsTo) ? "reported" : "his"
  );
  const toldThere =
    reported.length > 0
      ? deliverHandedWork(db, assignment, {
          asks: reported.map((r) => r.record.ask),
          isFailure: true,
          openCards: "ignored",
          refs: [],
          text: stopped,
        })
      : undefined;
  const at = clock().toISOString();
  const news = his.find(
    ({ record: { failureToldAt } }) =>
      failureToldAt === undefined ||
      hasMovedSince(db, assignment, failureToldAt)
  );
  const reply =
    news === undefined
      ? null
      : insertLateReplyEntry(db, {
          answer: text,
          assignmentId: assignment,
          at,
          follows: news.entry,
          refs: [],
        });
  if (reply !== null) {
    for (const { entry, record } of his) {
      saveRecord(db, { entry, record: { ...record, failureToldAt: at } });
    }
    oweThreadPush(db, "thread.failed", reply, clock());
  }
  return his.length > 0 || toldThere !== undefined;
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
    saveRecord(db, {
      entry,
      record: { ...record, result: { ...result, readAt } },
    });
  }
  const taken = new Map<string, TakenResult>();
  const given = unread.length > 0 ? unread : came.slice(-1);
  for (const { entry, result } of given) {
    const { at, isFailure, text } = result;
    taken.set(`${at}\0${text}`, { entry, isFailure, text });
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

/** Moves told ask `ask`, which the assignment it was handed to closed without reading, to `to`: its result is owed there now. */
export function moveHandedWork(db: Database, ask: string, to: string): void {
  const row = db
    .query<{ from: string; record: string }, [string]>(
      `select h.assignment_id as [from], c.value as record from handed_work h
        join cursor c on c.name = 'work:' || h.entry_id || ':' || h.ask where h.ask = ?`
    )
    .get(ask);
  if (row === null || row.from === to) {
    return;
  }
  const { from } = row;
  runWrite(db, "update handed_work set assignment_id = ? where ask = ?", [
    to,
    ask,
  ]);
  const { reportsTo } = parseHandedRecord(row.record);
  const awaited =
    reportsTo === undefined ? undefined : readAwaitedResults(db, reportsTo);
  if (reportsTo !== undefined && awaited !== undefined) {
    // Another ask's result it left unread is still waited for.
    const now = hasUnreadResult(db, from, reportsTo) ? [from, to] : [to];
    saveCursor(
      db,
      awaitedResultsName(reportsTo),
      JSON.stringify({
        ...awaited,
        results: awaited.results.flatMap((r) => (r === from ? now : [r])),
      })
    );
  }
}
