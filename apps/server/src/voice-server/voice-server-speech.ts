import { existsSync } from "node:fs";

import { iso, MIN } from "../core/clock";
import {
  CONVERSATION_ENDS_AFTER,
  RECORDING_ENDS_ON_SILENCE_AFTER,
  WAKE_TOLERANCE_MS,
} from "../core/quiet";
import type { Store } from "./voice-store";
import { readStore, storeFiles } from "./voice-store";
import { dbOf } from "./voice-store-db";
import { LIVE, OVERLAPS, overlapArgs, turnRef } from "./voice-turns";

// Whether the words of a stretch of speech are in, by the voice server's own signals and spans (the contract's `endedOnSilence`
// and `closed`, the states and pages of its recordings), never a timing rule of Life's: the hearing (`host/watcher/hear.ts`)
// and the agent service's calls (`events/events.ts`, `agent-service/wakes/agent-service-polls.ts`) both ask here.

/** Whether the voice server says nobody spoke for `RECORDING_ENDS_ON_SILENCE_AFTER` after a recording (the contract's `endedOnSilence`). */
export const endedOnSilence = (store: Store, jobId: string) =>
  dbOf(store)
    .query<{ ended_on_silence: number | null }, [string]>(
      "select ended_on_silence from transcription_jobs where id = ?"
    )
    .get(jobId)?.ended_on_silence === 1;

/** Matched on-device wake detector interval persisted on a job, or null when none matched; `closedAt`, where his request ended for good. */
export const wakeRangeOf = (
  store: Store,
  jobId: string
): { closedAt?: string; end: string; start: string } | null => {
  const row = dbOf(store)
    .query<
      {
        closed_at: string | null;
        wake_end_at: string | null;
        wake_start_at: string | null;
      },
      [string]
    >(
      `select wake_start_at, wake_end_at, iif(wake_closed = 1, wake_speech_end_at, null) closed_at
      from transcription_jobs where id = ?`
    )
    .get(jobId);
  if (row === null || row.wake_start_at === null || row.wake_end_at === null) {
    return null;
  }
  return {
    end: row.wake_end_at,
    start: row.wake_start_at,
    ...(row.closed_at !== null && { closedAt: row.closed_at }),
  };
};

/** Whether a recording whose request ended for good matches `where`. Throws when the store can't be read. */
function hasClosedRequest(where: string, args: string[]): boolean {
  if (!existsSync(storeFiles().file)) {
    return false;
  }
  const store = readStore();
  try {
    return (
      dbOf(store)
        .query(
          `select 1 from transcription_jobs where wake_closed = 1 and ${where} limit 1`
        )
        .get(...args) !== null
    );
  } finally {
    store.close();
  }
}

/** Whether a request of his ended for good from `from` until before `to` (ISO): what he said at `to` is no more of it. */
export function hasRequestClosedBetween(from: string, to: string): boolean {
  try {
    return hasClosedRequest(
      "wake_speech_end_at >= ? and wake_speech_end_at < ?",
      [iso(Date.parse(from)), iso(Date.parse(to))]
    );
  } catch {
    // A store not readable now (busy, half made) never stalls the intake: not closed, as without a mark.
    return false;
  }
}

/**
 * Whether the request of the "Hey Life" wake that started at `wakeStart` (ISO, within `WAKE_TOLERANCE_MS`) ended for
 * good. Throws when the store can't be read: a send never takes that for "not closed".
 */
export const hasClosedWakeAt = (wakeStart: string) =>
  hasClosedRequest(
    "wake_start_at between ? and ? and wake_speech_end_at >= ?",
    [
      iso(Date.parse(wakeStart) - WAKE_TOLERANCE_MS),
      iso(Date.parse(wakeStart) + WAKE_TOLERANCE_MS),
      iso(Date.parse(wakeStart)),
    ]
  );

/**
 * Whether a request ended for good in recording `jobId` at or after `saidAt` (ISO), where an ask of it starts. A
 * recording of two "Hey Life" keeps only the first one's start, so the second ask matches no wake. Throws as
 * `hasClosedWakeAt`.
 */
export const hasClosedInRecordingFrom = (jobId: string, saidAt: string) =>
  hasClosedRequest("id = ? and wake_speech_end_at >= ?", [
    jobId,
    iso(Date.parse(saidAt)),
  ]);

/** A recording whose wake his phone marked ("On it"). */
export interface MarkedJob {
  id: string;
  state: string | null;
  wake_end_at: string;
  wake_start_at: string;
}

/** The recordings his phone marked a wake in at `since` or after it. */
export const readMarkedJobs = (store: Store, since: string): MarkedJob[] =>
  dbOf(store)
    .query<MarkedJob, [string]>(
      `select id, state, wake_start_at, wake_end_at from transcription_jobs
        where wake_start_at is not null and wake_end_at is not null and julianday(wake_start_at) >= julianday(?)`
    )
    .all(since);

/** The recordings of phone source `sourceId`. */
export const readJobsOfSource = (store: Store, sourceId: string): Set<string> =>
  new Set(
    dbOf(store)
      .query<{ id: string }, [string]>(
        "select id from transcription_jobs where source_id = ?"
      )
      .all(sourceId)
      .map((r) => r.id)
  );

/** The live conversation of `sourceId`'s last turn that overlaps `from`..`to` (both inclusive). */
export const latestConversationOfSource = (
  store: Store,
  sourceId: string,
  from: string,
  to: string
): string | undefined =>
  dbOf(store)
    .query<{ conversation: string }, [string, string, string]>(
      `select t.conversation_id as conversation
      from turns t
      join conversations c on c.id = t.conversation_id
      join transcription_jobs j on j.id = t.job_id
      where ${LIVE} and j.source_id = ?3 and t.start_at <= ?2 and coalesce(t.end_at, t.start_at) >= ?1
      order by t.start_at desc, t.job_id desc, t.turn_index desc limit 1`
    )
    .get(from, to, sourceId)?.conversation;

/**
 * Whether the voice server closed a short (< 1 min) recording without waiting for 30 s of silence:
 * in `cutter.ts` that happens only on an accelerated wake-word or button-press cut, never a cap or mid-conversation cut.
 */
export const isAcceleratedCut = (store: Store, jobId: string) => {
  const row = dbOf(store)
    .query<
      {
        capture_end: string | null;
        capture_start: string | null;
        ended_on_silence: number | null;
      },
      [string]
    >(
      "select ended_on_silence, capture_start, capture_end from transcription_jobs where id = ?"
    )
    .get(jobId);
  if (
    row === null ||
    row.ended_on_silence !== 0 ||
    row.capture_start === null ||
    row.capture_end === null
  ) {
    return false;
  }
  const spanMs = Date.parse(row.capture_end) - Date.parse(row.capture_start);
  return Number.isFinite(spanMs) && spanMs >= 0 && spanMs < MIN;
};

/** Whether the voice server has settled a conversation (the contract's `closed`). */
export const isConversationClosed = (store: Store, conversation: string) =>
  dbOf(store)
    .query<{ closed: number | null }, [string]>(
      "select closed from conversations where id = ?"
    )
    .get(conversation)?.closed === 1;

/**
 * Whether speech after turn `turn` is complete by the voice server's own signals: its recording ended on silence, or its
 * conversation is settled. Else the next recording may go on with it.
 */
export const isSettledAfter = (
  store: Store,
  turn: { conversation: string; jobId: string }
) =>
  endedOnSilence(store, turn.jobId) ||
  isConversationClosed(store, turn.conversation);

interface InsideRow {
  closed: number | null;
  conversation: string;
  conversation_end: string;
  first_page: number | null;
  job_id: string;
  recording_end: string;
  source_id: string | null;
  start_at: string;
  turn_index: number;
}

/**
 * The recordings of speech from `from` to `to` (ISO instants, `to` exclusive) once their words are in, else null: one
 * entry per conversation holding turns that overlap the span (`OVERLAPS`, as `fetch` cut to it reads them), its id now (`conversation`: what the agent service matches a recording by), `turn` the
 * ref of its first (`fetch` opens it as it is now, so it survives the voice server regrouping the conversation) and `turns` how
 * many. Null too when no turn overlaps, until the store has moved past the call with nothing of it still to come: then
 * none (`[]`), the call was not recorded (the pendant was off). A recording of it that lands later is heard then.
 *
 * Each contributing source must have a turn at or after `to`, or its last overlapping turn must
 * belong to a recording that ended on silence and ended within
 * `RECORDING_ENDS_ON_SILENCE_AFTER` of `to`; or its conversation is closed and its end plus
 * `CONVERSATION_ENDS_AFTER` reaches `to`. In every case no recording of that source may be still to come between the
 * call's and the one the words are read through (`isPendingBefore`).
 * A failed recording is terminal. A queued recording or a withdrawn page still due holds the call
 * until its recovery window ends (`CALLS_BACK`).
 */
export function recordingsOf(store: Store, from: string, to: string) {
  const db = dbOf(store);
  const inside = db
    .query<InsideRow, [string, string, string]>(
      `select t.job_id, t.turn_index, t.start_at, t.conversation_id as conversation, c.end_at as conversation_end,
        c.closed, j.source_id, j.first_page,
        (select max(coalesce(o.end_at, o.start_at)) from turns o where o.job_id = t.job_id) as recording_end
      from turns t join conversations c on c.id = t.conversation_id
      left join transcription_jobs j on j.id = t.job_id
      where ${LIVE} and ${OVERLAPS} order by t.start_at, t.job_id, t.turn_index`
    )
    .all(...overlapArgs(from, to));
  // In turn order. Without a source id, only the recording itself can establish continuity.
  const lastBySource = new Map(
    inside.map((r) => [
      r.source_id === null ? `job:${r.job_id}` : `source:${r.source_id}`,
      r,
    ])
  );
  if (hasPendingInSpan(store, from, to)) {
    return null;
  }
  if (!lastBySource.size) {
    return isPastUnrecorded(store, from, to) ? [] : null;
  }
  for (const last of lastBySource.values()) {
    if (!isSourceSettledThrough(store, last, from, to)) {
      return null;
    }
  }
  return [...Map.groupBy(inside, (r) => r.conversation).values()].flatMap(
    ([first, ...rest]) =>
      first
        ? [
            {
              conversation: first.conversation,
              lastAt: (rest.at(-1) ?? first).start_at,
              turn: turnRef(first.job_id, first.turn_index, first.start_at),
              turns: rest.length + 1,
            },
          ]
        : []
  );
}

/**
 * Whether the store has moved past `from`..`to` with no turn in it: it holds a later turn, and none of that turn's
 * source's recordings before it is still to come (`isPendingBefore`).
 */
function isPastUnrecorded(store: Store, from: string, to: string) {
  const after = dbOf(store)
    .query<{ first_page: number | null; source_id: string | null }, [string]>(
      `select j.source_id, j.first_page from turns t join conversations c on c.id = t.conversation_id
        left join transcription_jobs j on j.id = t.job_id
        where ${LIVE} and t.start_at >= ? order by t.start_at limit 1`
    )
    .get(to);
  return (
    !!after &&
    (after.source_id === null ||
      !isPendingBefore(store, after.source_id, from, to, after.first_page))
  );
}

/** How soon after a call rings his first words on it are recorded (at most 2 minutes on 54 calls, 5 Dec 2026). */
export const PICKED_UP_WITHIN = 3 * MIN;

/**
 * When a call he picked up on another device ended, as far as the voice store knows (its length is not on the Mac): the
 * end of the conversation holding the first turn within `PICKED_UP_WITHIN` of its ring, once the voice server closed
 * it. Null while that conversation is open; the ring plus `PICKED_UP_WITHIN` when no turn is there (not recorded, or
 * not in yet: `recordingsOf` tells).
 * ponytail: a call joined into a conversation already going runs to that conversation's end; the phone reporting its
 * calls' ends (CallKit) would make it exact.
 */
export function pickedUpCallEndOf(store: Store, rang: string) {
  const db = dbOf(store);
  const answered = iso(Date.parse(rang) + PICKED_UP_WITHIN);
  const first = db
    .query<{ closed: number | null; end_at: string }, [string, string]>(
      `select c.end_at, c.closed from turns t join conversations c on c.id = t.conversation_id
        where ${LIVE} and t.start_at >= ?1 and t.start_at < ?2 order by t.start_at limit 1`
    )
    .get(rang, answered);
  if (!first) {
    return answered;
  }
  return first.closed === 1 ? first.end_at : null;
}

function isSourceSettledThrough(
  store: Store,
  last: InsideRow,
  from: string,
  to: string
) {
  const after = dbOf(store)
    .query<{ first_page: number | null }, [string | null, string]>(
      `select j.first_page from turns t join conversations c on c.id = t.conversation_id
        left join transcription_jobs j on j.id = t.job_id
        where ${LIVE} and ${last.source_id === null ? "t.job_id" : "j.source_id"} = ?1
        and t.start_at >= ?2 order by t.start_at limit 1`
    )
    .get(last.source_id ?? last.job_id, to);
  const [ended, closedBy] = [
    Date.parse(last.recording_end) + RECORDING_ENDS_ON_SILENCE_AFTER,
    Date.parse(last.conversation_end) + CONVERSATION_ENDS_AFTER,
  ];
  const stop = Date.parse(to);
  const settled =
    (endedOnSilence(store, last.job_id) && ended >= stop) ||
    (last.closed === 1 && closedBy >= stop);
  // The recording whose pages the words are read through: the later one, else the last inside.
  const through = after ?? (settled ? last : null);
  return (
    !!through &&
    (last.source_id === null ||
      !isPendingBefore(store, last.source_id, from, to, through.first_page))
  );
}

/** Whether any queued or submitted recording's capture bounds overlap `[from, to)`. */
function hasPendingInSpan(store: Store, from: string, to: string) {
  const db = dbOf(store);
  return Boolean(
    db
      .query<{ n: number }, [string, string]>(
        `select 1 as n from transcription_jobs
         where state in ('queued', 'submitted')
           and capture_start is not null and capture_end is not null
           and capture_start < ?2 and capture_end > ?1
         limit 1`
      )
      .get(from, to)
  );
}

/**
 * Whether a recording of phone source `source` with pages before `page` is still to come, only after the recording of
 * the source's last turn before `from` (any, with no turn before): queued or submitted (unless its capture bounds are
 * known and outside `[from, to)`), or withdrawn and held by no other recording yet (the voice server sends its pages
 * again, often joined into a recording that starts at another page). A row stored before `last_page` holds only its
 * first page. Nothing is known of a recording with no pages (`page` null).
 */
function isPendingBefore(
  store: Store,
  source: string,
  from: string,
  to: string,
  page: number | null
) {
  const db = dbOf(store);
  const before = db
    .query<{ first_page: number }, [string, string]>(
      `select j.first_page from turns t join transcription_jobs j on j.id = t.job_id
        where j.source_id = ?1 and j.first_page is not null and t.start_at < ?2 order by t.start_at desc limit 1`
    )
    .get(source, from)?.first_page;
  return Boolean(
    db
      .query<{ n: number }, [string, number | null, number, string, string]>(
        `select 1 as n from transcription_jobs w where w.source_id = ?1 and w.first_page > ?3 and w.first_page < ?2
          and ((w.state in ('queued', 'submitted') and (w.capture_start is null or w.capture_end is null or (w.capture_start < ?5 and w.capture_end > ?4)))
            or (w.state = 'withdrawn' and not exists (select 1 from transcription_jobs a
              where a.source_id = ?1 and a.state is not 'withdrawn' and a.first_page <= w.first_page
              and coalesce(a.last_page, a.first_page) >= w.first_page))) limit 1`
      )
      .get(source, page, before ?? -1, from, to)
  );
}
