import { z } from "zod";

import { readCursor } from "../../agent-service-reads/agent-service-read";
import { isQuestionAskKey } from "../../agent-service-reads/open-questions";
import {
  OWNER_DAY_CURSOR,
  ownerDayAt,
} from "../../agent-service-reads/owner-day";
import {
  requestCloseOf,
  readLiveEntryAskKey,
  tappedWakeEntriesSinceOf,
  threadEntriesAskedBetweenOf,
} from "../../agent-service-reads/thread-history-reads";
import { SPOKEN_KEY } from "../../agent-service-reads/thread-reads";
import { clock, HOUR } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { WAKE_MARK_MS, WAKE_TOLERANCE_MS } from "../../core/quiet";
import { REPLY_REACTED } from "../../events/events";
import { spokenAsksOf } from "../../host/life-thread/life-thread";
import {
  LIVE_VOICE_HELD,
  PARTLY_UNCONFIRMED,
  TURNED_AWAY,
} from "../../memory/owner-requests/owner-request-delivery";
import {
  hasClosedInRecording,
  hasClosedWakeAt,
} from "../../voice-server/voice-server-speech";
import {
  SPOKEN_CANCELLED,
  type MainSessionAsk,
} from "../../wire/main-session-wire";
import { queue } from "../store/agent-event-writes";
import type { AgentService } from "../store/agent-service-writes";
import {
  runAgentServiceTransaction,
  saveCursor,
} from "../store/agent-service-writes";
import { insertLateReplyEntry } from "../store/thread-notice-writes";
import {
  insertCancelledWakeEntry,
  insertThreadEntryWithFiles,
  insertWakeDismissedEntry,
  recordThreadEntryOutcome,
  recordThreadEntryTold,
  updateThreadEntryReactions,
} from "../store/thread-writes";

// The thread entries of his asks (`thread_entry`, the agent service's store: `agent-service-reads/agent-service-schema.ts`): the one place that opens one,
// reads one by its key, writes the main session's answer onto one, ends one with a line, records the cards its prompt
// was told of, writes one that follows his ask (an agent's late reply, a forwarded ask's result) and puts a reaction on one
// (his, on an agent's late reply, also to that agent). Its turn link (`turn_id`) is set and cleared by the turn's claim
// and unclaim (`agent-turns/run-agent-turn.ts`) and by a steer (`main-session.ts`), in their own transactions; his
// deletions have their own writer (`thread-deletions.ts`).

const questionTimeOf = (key: string) => `question_written_at:${key}`;

/** The phone's clock, even after a restart. Arrival time cannot order taps from two phones. */
export const questionWrittenAt = (db: AgentService["db"], key: string) =>
  readCursor(db, questionTimeOf(key));

/** His ask as a new thread entry, with its files in his order: its id. A tap's ask keeps its wake and when he tapped. */
export const openEntry = (
  db: AgentService["db"],
  ask: MainSessionAsk & { fromConnectedAssistant?: true }
) =>
  db.transaction(() => {
    const now = clock();
    const askedAt = now.toISOString();
    const id = insertThreadEntryWithFiles(db, {
      askedAt,
      files: ask.files,
      isFromConnectedAssistant: ask.fromConnectedAssistant === true,
      isFromNotification: ask.fromNotification === true,
      isLiveVoice: ask.input === "live",
      isPartlyUnconfirmed: ask.isPartlyUnconfirmed === true,
      isPendantPaused: ask.press?.isPaused === true,
      key: ask.key ?? null,
      pressId: ask.press?.id,
      screen: ask.screen ? JSON.stringify(ask.screen) : null,
      ...(ask.wakeStart !== undefined && {
        wake: {
          isClosed: ask.closed === true,
          sentAt: ask.wroteAt ?? askedAt,
          ...(ask.speechStart !== undefined && {
            speechStart: ask.speechStart,
          }),
          start: ask.wakeStart,
        },
      }),
      words: ask.words ?? "",
    });
    if (
      ask.key !== undefined &&
      ask.wroteAt !== undefined &&
      isQuestionAskKey(ask.key)
    ) {
      saveCursor(db, questionTimeOf(ask.key), ask.wroteAt);
    }
    const day = ownerDayAt(db, now);
    if (day !== undefined) {
      saveCursor(db, OWNER_DAY_CURSOR, JSON.stringify(day));
    }
    return id;
  })();

/** How far his phone's clock may stand from Life's: how much wider than its own times each lookup by a wake's start reads. */
const PHONE_CLOCK_WITHIN_MS = HOUR;

/** `ms` as Life stores an instant: the index's string bound only; every decision compares numbers. */
const storedAt = (ms: number) => new Date(ms).toISOString();

/**
 * The one span rule, both ways: speech said at `saidAt` (ms) belongs to his tap on the wake that started at `start`
 * when it was said from that wake (less `WAKE_TOLERANCE_MS`) to his tap, `sentAt` (ms, his phone's clock, never after
 * Life got it): his tap sent it, so the pendant's ask of it opens nothing, and a tap on it after that ask landed asks
 * nothing again.
 */
const isInTappedSpan = (saidAt: number, start: number, sentAt: number) =>
  start - WAKE_TOLERANCE_MS <= saidAt && saidAt <= sentAt;

/**
 * Whether two wake starts (ms) are the same "Hey Life": both stamped by his phone, so this needs no clock of Life's
 * to agree with it, and it holds before the span is read.
 */
const isSameWake = (a: number, b: number) =>
  Math.abs(a - b) <= WAKE_TOLERANCE_MS;

/**
 * Where a sent entry's speech starts, when it is a follow-up: he spoke on after an earlier send of the same wake, so
 * its speech starts more than `WAKE_TOLERANCE_MS` after it. Undefined for a wake's first send.
 */
export const followUpStartOf = (e: {
  speechStart?: string | null;
  wakeStart: string;
}) => {
  const start = Date.parse(e.speechStart ?? e.wakeStart);
  return start - Date.parse(e.wakeStart) > WAKE_TOLERANCE_MS
    ? start
    : undefined;
};

/** When his tap went: when he tapped (`wake_sent_at`), never after Life got it. */
const tapSentAtOf = (e: { askedAt: string; sentAt: string | null }) =>
  Math.min(Date.parse(e.sentAt ?? e.askedAt), Date.parse(e.askedAt));

/**
 * Whether the "Hey Life" that started at `wakeStart` was still being said at his × (`cancelledAt`, ms): his phone did not
 * know of it yet, so the × dropped only the ask before it (29 Dec 2026: closing a false alarm swallowed the real ask).
 */
export const isWakeAfterCancel = (wakeStart: string, cancelledAt: number) =>
  Date.parse(wakeStart) + WAKE_MARK_MS > cancelledAt;

/**
 * The entry his tap (or his phone at his speech end) sent from the "Hey Life" bubble that holds pendant speech `said`
 * (its first turn's instant and matched wake's start, `saidAtOf`), if any, and when it went (ms): its own wake, else
 * its span. A follow-up holds only its own span, never its wake's speech. A deleted one counts: what he deleted never
 * runs again from the pendant. Its tap is found however late Life got it.
 */
export function tappedEntryHolding(
  db: AgentService["db"],
  said: {
    rootWakeStart?: string;
    saidAt: string;
    saidEnd?: string;
    wakeStart?: string;
  }
) {
  const saidAt = saidAtOf(said);
  if (!Number.isFinite(saidAt)) {
    return undefined;
  }
  const saidEnd =
    said.saidEnd === undefined ? Number.NaN : Date.parse(said.saidEnd);
  const held = tappedWakeEntriesSinceOf(
    db,
    storedAt(saidAt - PHONE_CLOCK_WITHIN_MS)
  ).find((e) => {
    const followUpStart = followUpStartOf(e);
    const start = Date.parse(e.wakeStart);
    const sentAt = tapSentAtOf(e);
    if (
      followUpStart === undefined &&
      said.wakeStart !== undefined &&
      isSameWake(Date.parse(said.wakeStart), start)
    ) {
      return true;
    }
    if (
      e.isCancelled === 1 &&
      said.wakeStart !== undefined &&
      isWakeAfterCancel(said.wakeStart, sentAt)
    ) {
      return false;
    }
    if (isInTappedSpan(saidAt, followUpStart ?? start, sentAt)) {
      return true;
    }
    if (e.isCancelled === 1 && followUpStart === undefined) {
      if (
        said.rootWakeStart !== undefined &&
        isSameWake(Date.parse(said.rootWakeStart), start)
      ) {
        return true;
      }
      if (
        Number.isFinite(saidEnd) &&
        saidAt <= sentAt &&
        saidEnd >= start - WAKE_TOLERANCE_MS
      ) {
        return true;
      }
    }
    return false;
  });
  return (
    held && {
      id: held.id,
      isCancelled: held.isCancelled === 1,
      sentAt: tapSentAtOf(held),
    }
  );
}

type SpokenAsk =
  ReturnType<typeof spokenAsksOf> extends Map<string, infer A> ? A : never;

/**
 * The entry that already holds his tap on the wake that started at `wakeStart`, tapped at `sentAt` (ISO): an earlier
 * tap on that wake (deleted included), or a pendant ask (never a press) of that same wake, or said in that tap's span
 * whatever wake it matched or none, however late Life heard it. With a `speechStart` that makes the
 * send a follow-up, only that same follow-up, a pendant ask said in its span, or one of the same wake whose recording
 * already held it (`isHeldFollowUp`); the rest he dropped, when it starts there (`dropWakeRest`); and the wake's first
 * send once he cancelled or deleted it, so nothing more of that wake runs.
 */
export function wakeEntryOf(
  db: AgentService["db"],
  wakeStart: string,
  sentAt: string,
  speechStart?: string
) {
  const start = Date.parse(wakeStart);
  const followUpStart = followUpStartOf({ speechStart, wakeStart });
  const tappedAt = Math.min(Date.parse(sentAt), clock().getTime());
  const near = threadEntriesAskedBetweenOf(
    db,
    storedAt(start - WAKE_TOLERANCE_MS),
    storedAt(Math.max(clock().getTime(), start + PHONE_CLOCK_WITHIN_MS))
  );
  const tapped = near.find((e) => {
    if (e.wakeStart === null || Date.parse(e.wakeStart) !== start) {
      return false;
    }
    const sent = followUpStartOf({ ...e, wakeStart: e.wakeStart });
    return (
      sent === followUpStart ||
      (e.isCancelled === 1 &&
        (sent === undefined ||
          (followUpStart !== undefined &&
            isInTappedSpan(followUpStart, sent, tapSentAtOf(e)))))
    );
  });
  if (tapped) {
    return tapped.id;
  }
  const spoken = near.flatMap((e) =>
    e.askKey !== null && SPOKEN_KEY.test(e.askKey)
      ? [{ askKey: e.askKey, id: e.id }]
      : []
  );
  const asks = spokenAsksOf(spoken, {
    withTurnEnds: followUpStart !== undefined,
  });
  // A send took this ask's turns that started before it went, whole (`laterWordsOf`): one that runs on into the
  // follow-up, or whose end can't be read, may hold words nothing asked. Asking twice beats losing them.
  const hasAskedAll = (a: SpokenAsk, into: number) => {
    const sent = tappedEntryHolding(db, a);
    return (
      sent === undefined ||
      a.turnsSaid?.every((t) => {
        const at = Date.parse(t.at);
        const isTaken =
          at <= sent.sentAt ||
          (at <= tappedAt &&
            tappedEntryHolding(db, { saidAt: t.at }) !== undefined);
        return !isTaken || (t.end !== undefined && Date.parse(t.end) <= into);
      }) === true
    );
  };
  // The recording landed first: its ask runs from before the follow-up's end to over `WAKE_TOLERANCE_MS` into it. Never
  // compared with that end: his phone's audio runs on through the quiet after his last word.
  const isHeldFollowUp = (a: SpokenAsk) =>
    followUpStart !== undefined &&
    a.rootWakeStart !== undefined &&
    a.speechEnd !== undefined &&
    isSameWake(Date.parse(a.rootWakeStart), start) &&
    saidAtOf(a) <= tappedAt &&
    Date.parse(a.speechEnd) - followUpStart > WAKE_TOLERANCE_MS &&
    hasAskedAll(a, followUpStart);
  return spoken.find((e) => {
    const a = asks.get(e.askKey);
    return (
      a !== undefined &&
      !a.isPress &&
      a.markedWakeEnd === undefined &&
      a.refusedTurn === undefined &&
      !a.isVoiceUnverified &&
      ((followUpStart === undefined &&
        a.wakeStart !== undefined &&
        isSameWake(Date.parse(a.wakeStart), start)) ||
        isInTappedSpan(saidAtOf(a), followUpStart ?? start, tappedAt) ||
        isHeldFollowUp(a))
    );
  })?.id;
}

/**
 * Whether his request in entry `id` closed for good because he turned to something else: his phone said so with the
 * words it sent, or the voice server did on the recording of its wake or on the one it was said in. Read at each use:
 * the mark can land late. Throws when that can't be told (no such entry, a store not readable now).
 */
export function isRequestClosed(db: AgentService["db"], id: number): boolean {
  const entry = requestCloseOf(db, id);
  if (!entry) {
    throw new Error(`no thread entry ${id}`);
  }
  if (entry.isMarked === 1) {
    return true;
  }
  const said =
    entry.askKey === null ? undefined : spokenAsksOf([entry]).get(entry.askKey);
  const wakeStart = entry.wakeStart ?? said?.rootWakeStart;
  return (
    (wakeStart !== undefined && hasClosedWakeAt(wakeStart)) ||
    (said?.jobId !== undefined && hasClosedInRecording(said.jobId))
  );
}

/**
 * Why a send on entry `id` waits for his own Send, else undefined: partly unconfirmed words (someone near him may have
 * spoken after his greeting) or a request that closed because he turned to something else.
 */
export function requestSendHoldOf(
  db: AgentService["db"],
  id: number
): string | undefined {
  const entry = requestCloseOf(db, id);
  if (!entry) {
    throw new Error(`no thread entry ${id}`);
  }
  if (entry.isLiveVoice === 1) {
    return LIVE_VOICE_HELD;
  }
  if (entry.isPartlyUnconfirmed === 1) {
    return PARTLY_UNCONFIRMED;
  }
  return isRequestClosed(db, id) ? TURNED_AWAY : undefined;
}

/** When a pendant ask's speech was said, as the span rule reads it: its matched wake's start, else its first turn's. */
export const saidAtOf = (a: { saidAt: string; wakeStart?: string }) =>
  Date.parse(a.wakeStart ?? a.saidAt);

/**
 * Marks a "Hey Life" wake cancelled on the host: if a live entry already owns `wakeStart`, returns its `askKey` so
 * the caller can stop it; otherwise records a deleted tombstone entry owning `wakeStart` (or a visible quiet
 * `wake_dismissed` row when `cancelReason === "spoken_cancelled"`) so neither a racing verified send nor a later
 * batch upload will run it.
 */
export const cancelWakeEntry = (
  db: AgentService["db"],
  wakeStart: string,
  sentAt?: string,
  cancelReason?: "spoken_cancelled"
): { alreadyAskedKey?: string; id: number; isVisible?: boolean } =>
  runAgentServiceTransaction(db, () => {
    const at = sentAt ?? clock().toISOString();
    const existing = wakeEntryOf(db, wakeStart, at);
    if (existing !== undefined) {
      const alreadyAskedKey = readLiveEntryAskKey(db, existing) ?? undefined;
      // Record a cancelled tombstone too when a racing live entry already existed so later batch intake never runs
      // `laterWordsOf` as a continuation for this cancelled wake.
      if (alreadyAskedKey !== undefined) {
        const tombstoneId = insertCancelledWakeEntry(db, { at, wakeStart });
        return { alreadyAskedKey, id: tombstoneId };
      }
      return { id: existing };
    }
    if (cancelReason === "spoken_cancelled") {
      return {
        id: insertWakeDismissedEntry(db, {
          at,
          error: SPOKEN_CANCELLED,
          wakeSentAt: at,
          wakeStart,
        }),
        isVisible: true,
      };
    }
    return { id: insertCancelledWakeEntry(db, { at, wakeStart }) };
  });

/** Records a visible quiet `wake_dismissed` entry (spoken cancel or no-request wake) in one transaction. */
export const recordWakeDismissedEntry = (
  db: AgentService["db"],
  e: {
    at?: string;
    error: string;
    key?: string | null;
    wakeSentAt?: string;
    wakeStart?: string;
  }
) =>
  runAgentServiceTransaction(db, () =>
    insertWakeDismissedEntry(db, {
      at: e.at ?? clock().toISOString(),
      error: e.error,
      key: e.key ?? null,
      wakeSentAt: e.wakeSentAt,
      wakeStart: e.wakeStart,
    })
  );

/**
 * Marks only the rest of a wake cancelled: what he said from `speechStart`, where the words he had already sent end, to
 * his × at `sentAt`. Nothing he sent is stopped or hidden. Always a follow-up's span, however soon he sent, so it never
 * reads as the wake itself cancelled; a cancel his phone sends again finds the mark it left.
 */
export const dropWakeRest = (
  db: AgentService["db"],
  wakeStart: string,
  speechStart: string,
  sentAt?: string
) =>
  runAgentServiceTransaction(db, () => {
    const at = sentAt ?? clock().toISOString();
    const start = storedAt(
      Math.max(
        Date.parse(speechStart),
        Date.parse(wakeStart) + WAKE_TOLERANCE_MS + 1
      )
    );
    const held = tappedEntryHolding(db, { saidAt: start });
    if (held?.isCancelled !== true || held.sentAt < Date.parse(at)) {
      insertCancelledWakeEntry(db, { at, speechStart: start, wakeStart });
    }
  });

/**
 * An entry with no words of his that follows his ask `entry` while it stands (not deleted): `checked`, its words and
 * the refs it cites, already checked (`checkedTextOf`); `assignment`, the agent whose running agent service turn wrote it (his
 * reaction on it reaches that assignment), none for one no agent service turn wrote. Its id, or null when not written.
 */
export const followEntry = (
  db: AgentService["db"],
  entry: number,
  checked: { refs: string[]; text: string },
  assignment: string | null = null,
  kind: string | null = null
) =>
  insertLateReplyEntry(db, {
    answer: checked.text,
    assignmentId: assignment,
    at: clock().toISOString(),
    follows: entry,
    kind,
    refs: checked.refs,
  });

interface StoredEntry {
  answer: string | null;
  answered_at: string | null;
  deleted_at: string | null;
  error: string | null;
  id: number;
  kind: string | null;
  refs: string;
  screen: string | null;
  turn_id: number | null;
  words: string | null;
}

/** The thread entry of the ask kept under key `key`, if any: answered once `answered_at` is set (an answer or an error). */
export const askEntryOf = (db: AgentService["db"], key: string) =>
  db
    .query<StoredEntry, [string]>(
      "select id, words, answer, error, refs, answered_at, deleted_at, screen, turn_id, kind from thread_entry where ask_key = ?"
    )
    .get(key);

/** Writes the main session's answer onto entry `entry` (never a deleted one). */
export const answerEntry = (
  db: AgentService["db"],
  entry: number,
  { refs, text }: { refs: string[]; text: string }
) =>
  recordThreadEntryOutcome(db, entry, {
    answer: text,
    answeredAt: clock().toISOString(),
    refs,
  });

/** Ends entry `entry` with line `why`, answered now when `isEnded` (else a retry under its key asks again), with no push when `isQuiet`; never a deleted one. */
export const endEntryWith = (
  db: AgentService["db"],
  entry: number,
  why: string,
  isEnded: boolean,
  isQuiet = false
) =>
  recordThreadEntryOutcome(db, entry, {
    answeredAt: isEnded ? clock().toISOString() : null,
    error: why,
    isQuiet,
  });

/** Records the cards the prompt of entry `entry` was told were posted (`postedSinceOf`), written as the prompt is built: a retry rewrites its own. */
export const recordTold = (
  db: AgentService["db"],
  entry: number,
  told: readonly string[]
) => recordThreadEntryTold(db, entry, told);

/**
 * Puts reaction `r` by `by` on entry `entry`'s words (Life's) or answer (his): one each, a new one replacing it, null
 * taking it off. His, on an agent's late reply its agent service turn wrote, also reaches that assignment as `reply.reacted`,
 * which wakes its next turn (the main session hears his reactions at his next ask). Whether it changed it, or `missing`
 * when there is no such entry.
 */
export function react(
  db: AgentService["db"],
  entry: number,
  by: "life" | "owner",
  r: string | null
): "changed" | "missing" | "unchanged" {
  const row = db
    .query<
      { assignment: string | null; follows: number | null; reactions: string },
      [number]
    >(
      "select e.reactions, e.follows, t.assignment_id as assignment from thread_entry e left join turn t on t.id = e.turn_id and e.follows is not null where e.id = ? and e.deleted_at is null"
    )
    .get(entry);
  if (!row) {
    return "missing";
  }
  const reactions = parseJsonWith(
    row.reactions,
    z.array(z.object({ at: z.string(), by: z.string(), with: z.string() })),
    "thread_entry reactions"
  );
  const others = reactions.filter((x) => x.by !== by);
  if (reactions.find((x) => x.by === by)?.with === (r ?? undefined)) {
    return "unchanged";
  }
  const at = clock().toISOString();
  db.transaction(() => {
    updateThreadEntryReactions(
      db,
      entry,
      JSON.stringify(r === null ? others : [...others, { at, by, with: r }])
    );
    if (
      by === "owner" &&
      r !== null &&
      typeof row.assignment === "string" &&
      row.assignment !== ""
    ) {
      queue(db, REPLY_REACTED, [
        {
          assignment: row.assignment,
          eventId: `reaction:${entry}:${at}:${r}`,
          payload: { entry, follows: row.follows, with: r },
        },
      ]);
    }
  })();
  return "changed";
}
