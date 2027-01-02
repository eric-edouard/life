import type { Database } from "bun:sqlite";

import { readCursor } from "../../agent-service-reads/agent-service-read";
import { SPOKEN_KEY } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { runWrite, writing } from "./agent-service-writes";
import { oweThreadPush } from "./thread-push-queue";

// Store write transitions for owner asks, wake/press intake & flags, turn linkage, outcomes, progress, and reactions on `thread_entry`.
// System/agent notice inserts live in `thread-notice-writes.ts`; deletion blanking and `main_question` live in `thread-entry-maintenance.ts`.
// Store functions never open their own `db.transaction(...)`; callers own transaction boundaries.

/** Appends one confirmed act to entry `entryId`'s `acts`, in its own transaction: kept even if the turn then fails. */
export function keepThreadEntryAct(
  db: Database,
  entryId: number,
  act: unknown
) {
  writing(db, () => {
    runWrite(
      db,
      "update thread_entry set acts = json_insert(acts, '$[#]', json(?)) where id = ? and deleted_at is null",
      [JSON.stringify(act), entryId]
    );
  });
}

/** Keeps where the speech of `thread_entry` `id`, sent under a wake, starts. */
const writeSpeechStart = (db: Database, id: number, speechStart: string) =>
  runWrite(db, "insert or replace into cursor (name, value) values (?, ?)", [
    `thread_speech_start:${id}`,
    speechStart,
  ]);

/** Marks his request in `thread_entry` `id` closed for good: he turned to something else, so its message waits for his Send. */
export const markRequestClosed = (db: Database, id: number) =>
  runWrite(db, "insert or replace into cursor (name, value) values (?, ?)", [
    `thread_request_closed:${id}`,
    "1",
  ]);

/** Marks his request in `thread_entry` `id` as partly unconfirmed: a wake or press lacked full confirmation of his voice, so its message waits for his Send. */
const markPartlyUnconfirmed = (db: Database, id: number) =>
  runWrite(db, "insert or replace into cursor (name, value) values (?, ?)", [
    `thread_partly_unconfirmed:${id}`,
    "1",
  ]);

const askKeySpentCursorOf = (key: string) => `ask_key_spent:${key}`;

/** Spends ask key `key`: his Stop, tapped at `at`, came before its ask, which then never runs. Kept forever, for a phone may send it at any age. */
export const spendAskKey = (db: Database, key: string, at: string) =>
  runWrite(db, "insert or replace into cursor (name, value) values (?, ?)", [
    askKeySpentCursorOf(key),
    at,
  ]);

/** Marks the press in `thread_entry` `id` as made while the pendant was paused. */
const markPendantPaused = (db: Database, id: number) =>
  runWrite(db, "insert or replace into cursor (name, value) values (?, ?)", [
    `thread_press_paused:${id}`,
    "1",
  ]);

/** The press's own words arrived after all, so it is no longer one made while paused. */
const unmarkPendantPaused = (db: Database, id: number) =>
  runWrite(db, "delete from cursor where name = ?", [
    `thread_press_paused:${id}`,
  ]);

const FROM_NOTIFICATION = "thread_from_notification:";

/** Marks his ask in `thread_entry` `id` as tapped in a notification: every ending of it owes his phone a push. */
export const markFromNotification = (db: Database, id: number) =>
  runWrite(db, "insert or replace into cursor (name, value) values (?, ?)", [
    `${FROM_NOTIFICATION}${id}`,
    "1",
  ]);

/** Marks his request in `thread_entry` `id` as heard in a live voice conversation, so outgoing messages wait for his Send. */
const markLiveVoiceInput = (db: Database, id: number) =>
  runWrite(db, "insert or replace into cursor (name, value) values (?, ?)", [
    `thread_live_voice:${id}`,
    "1",
  ]);

/** Only a press that no turn claimed can take the arriving transcript. A prior hold survives. */
export function replaceUnclaimedPress(
  db: Database,
  id: number,
  words: string,
  marks: { isHeld: boolean; isPendantPaused: boolean }
) {
  db.transaction(() => {
    const changed = runWrite(
      db,
      "update thread_entry set words = ? where id = ? and turn_id is null and answered_at is null and deleted_at is null",
      [words, id]
    );
    if (changed.changes !== 1) {
      throw new Error("Press already claimed");
    }
    if (marks.isHeld) markPartlyUnconfirmed(db, id);
    if (marks.isPendantPaused) markPendantPaused(db, id);
    else unmarkPendantPaused(db, id);
  })();
}

/** Inserts a new `thread_entry` and its `thread_entry_file` rows in order. Returns the new entry id. */
export function insertThreadEntryWithFiles(
  db: Database,
  e: {
    askedAt: string;
    files?: readonly { id: string; name: string; type: string }[];
    isFromConnectedAssistant?: boolean;
    isFromNotification?: boolean;
    isLiveVoice?: boolean;
    isPartlyUnconfirmed?: boolean;
    isPendantPaused?: boolean;
    key: string | null;
    /** The pendant press that opens it: its key is a hash his phone could not match. */
    pressId?: string;
    screen: string | null;
    /** His tap on a "Hey Life" bubble's Send: its wake's start, optional captured audio start, and when he tapped (his phone's clock). */
    wake?: {
      isClosed?: boolean;
      sentAt: string;
      speechStart?: string;
      start: string;
    };
    words: string;
  }
) {
  const id = Number(
    runWrite(
      db,
      "insert into thread_entry (ask_key, asked_at, words, screen, wake_start, wake_sent_at) values (?, ?, ?, ?, ?, ?)",
      [
        e.key,
        e.askedAt,
        e.words,
        e.screen,
        e.wake?.start ?? null,
        e.wake?.sentAt ?? null,
      ]
    ).lastInsertRowid
  );
  if (e.wake?.speechStart !== undefined) {
    writeSpeechStart(db, id, e.wake.speechStart);
  }
  if (e.pressId !== undefined) {
    runWrite(db, "insert into cursor (name, value) values (?, ?)", [
      `thread_press:${id}`,
      e.pressId,
    ]);
  }
  if (e.isPendantPaused === true) {
    markPendantPaused(db, id);
  }
  if (e.wake?.isClosed === true) {
    markRequestClosed(db, id);
  }
  if (e.isPartlyUnconfirmed === true) {
    markPartlyUnconfirmed(db, id);
  }
  if (e.isLiveVoice === true) {
    markLiveVoiceInput(db, id);
  }
  if (e.isFromNotification === true) {
    markFromNotification(db, id);
  }
  if (e.isFromConnectedAssistant === true) {
    runWrite(db, "insert into cursor (name, value) values (?, ?)", [
      `thread_assistant:${id}`,
      "1",
    ]);
  }
  for (const [position, f] of (e.files ?? []).entries()) {
    runWrite(
      db,
      "insert into thread_entry_file (entry_id, position, file_id, name, type) values (?, ?, ?, ?, ?)",
      [id, position, f.id, f.name, f.type]
    );
  }
  return id;
}

/**
 * Inserts a deleted tombstone `thread_entry` for a cancelled "Hey Life" wake, or for only what he said after a send of
 * it (`speechStart`), so neither a racing verified send nor a later batch upload runs it, while keeping it invisible in
 * the chat thread.
 */
export function insertCancelledWakeEntry(
  db: Database,
  e: { at: string; speechStart?: string; wakeStart: string }
) {
  const id = Number(
    runWrite(
      db,
      "insert into thread_entry (ask_key, asked_at, words, screen, wake_start, wake_sent_at, deleted_at) values (null, ?, '', null, ?, ?, ?)",
      [e.at, e.wakeStart, e.at, e.at]
    ).lastInsertRowid
  );
  if (e.speechStart !== undefined) {
    writeSpeechStart(db, id, e.speechStart);
  }
  return id;
}

/**
 * Inserts a calm, visible `wake_dismissed` `thread_entry` (spoken cancellation or no-request wake): `words` is empty,
 * `error` carries the plain explanation, `answered_at` is set immediately (no push alert), and `wake_start` (when
 * known) blocks any racing live send or later batch upload/continuation for that wake.
 */
export function insertWakeDismissedEntry(
  db: Database,
  e: {
    at: string;
    error: string;
    key?: string | null;
    wakeSentAt?: string;
    wakeStart?: string;
  }
) {
  return Number(
    runWrite(
      db,
      "insert into thread_entry (ask_key, asked_at, words, screen, error, answered_at, wake_start, wake_sent_at, kind) values (?, ?, '', null, ?, ?, ?, ?, 'wake_dismissed')",
      [
        e.key ?? null,
        e.at,
        e.error,
        e.at,
        e.wakeStart ?? null,
        e.wakeStart !== undefined ? (e.wakeSentAt ?? e.at) : null,
      ]
    ).lastInsertRowid
  );
}

/** Links `thread_entry` `entryId` to running turn `turnId`. */
export const linkThreadEntryTurn = (
  db: Database,
  entryId: number,
  turnId: number
) =>
  runWrite(db, "update thread_entry set turn_id = ? where id = ?", [
    turnId,
    entryId,
  ]);

/** Clears `turn_id` and `told` on `thread_entry` `entryId` after an untaken steer. */
export const unlinkThreadEntryTurn = (db: Database, entryId: number) =>
  runWrite(
    db,
    "update thread_entry set turn_id = null, told = '[]' where id = ?",
    [entryId]
  );

/**
 * Writes an answer or error outcome onto non-deleted `thread_entry` `entryId` and clears any live progress. An ask from
 * a notification ends on any error, never left open for a retry: nobody is there to see it. `isQuiet` owes no push.
 */
export function recordThreadEntryOutcome(
  db: Database,
  entryId: number,
  outcome:
    | { answer: string; answeredAt: string; refs: readonly string[] }
    | { answeredAt: string | null; error: string; isQuiet?: boolean }
) {
  writing(db, () => {
    runWrite(db, "delete from cursor where name = ?", [
      `thread_progress:${entryId}`,
    ]);
    const isFromNotification =
      readCursor(db, `${FROM_NOTIFICATION}${entryId}`) !== null;
    const answeredAt =
      outcome.answeredAt ?? (isFromNotification ? clock().toISOString() : null);
    const row = db
      .query<
        { key: string | null; wakeStart: string | null },
        [string | null, string, string | null, string | null, number]
      >(
        "update thread_entry set answer = ?, refs = ?, error = ?, answered_at = ? where id = ? and deleted_at is null and answered_at is null returning ask_key as key, wake_start as wakeStart"
      )
      .get(
        "answer" in outcome ? outcome.answer : null,
        "answer" in outcome ? JSON.stringify(outcome.refs) : "[]",
        "error" in outcome ? outcome.error : null,
        answeredAt,
        entryId
      );
    // A spoken ask, a wake's live words his tap sent, or a tap in a notification: his phone hears how it ended.
    if (
      row &&
      answeredAt !== null &&
      !("isQuiet" in outcome && outcome.isQuiet === true) &&
      (isFromNotification ||
        SPOKEN_KEY.test(row.key ?? "") ||
        row.wakeStart !== null)
    ) {
      oweThreadPush(
        db,
        "answer" in outcome ? "thread.answered" : "thread.failed",
        entryId,
        new Date(answeredAt)
      );
    }
  });
}

/** Holds `refs` on open entry `entryId` while its answer streams, so his phone can fetch a picture at once; settling replaces them. */
export const holdThreadEntryRefs = (
  db: Database,
  entryId: number,
  refs: readonly string[]
) =>
  runWrite(
    db,
    "update thread_entry set refs = (select json_group_array(value) from (select value from json_each(thread_entry.refs) union select value from json_each(?))) where id = ? and deleted_at is null and answered_at is null",
    [JSON.stringify(refs), entryId]
  );

/** Ends each ask linked to ended turn `turn` that got no outcome with `error`, so a turn and its asks never part: their ids. */
export const endUnansweredEntriesOfTurn = (
  db: Database,
  turn: number,
  error: string,
  at: string
): number[] => {
  const open = db
    .query<{ id: number }, [number]>(
      "select id from thread_entry where turn_id = ? and follows is null and answered_at is null and deleted_at is null order by id"
    )
    .all(turn);
  for (const { id } of open) {
    recordThreadEntryOutcome(db, id, { answeredAt: at, error });
  }
  return open.map(({ id }) => id);
};

/** Ends each ask from a notification still waiting with `error`: at a start, once the cut turns ended theirs, nothing else will. */
export const endWaitingNotificationAsks = (
  db: Database,
  error: string,
  at: string
): void => {
  const waiting = db
    .query<{ id: number }, [string]>(
      "select e.id from cursor c join thread_entry e on e.id = cast(substr(c.name, length(?1) + 1) as integer) where c.name glob ?1 || '*' and e.answered_at is null and e.deleted_at is null order by e.id"
    )
    .all(FROM_NOTIFICATION);
  for (const { id } of waiting) {
    recordThreadEntryOutcome(db, id, { answeredAt: at, error });
  }
};

/** Stores the latest grounded tool step for an active thread entry so notification reads show real progress. */
export function recordThreadEntryProgress(
  db: Database,
  entryId: number,
  progress: { at: string; verb: string; what: string }
) {
  const key = `thread_progress:${entryId}`;
  runWrite(db, "insert or replace into cursor (name, value) values (?, ?)", [
    key,
    JSON.stringify(progress),
  ]);
}

/** Records the card ids shown to `thread_entry` `entryId`'s prompt. */
export const recordThreadEntryTold = (
  db: Database,
  entryId: number,
  told: readonly string[]
) =>
  runWrite(db, "update thread_entry set told = ? where id = ?", [
    JSON.stringify(told),
    entryId,
  ]);

/** Replaces `reactions` JSON on `thread_entry` `entryId`. */
export const updateThreadEntryReactions = (
  db: Database,
  entryId: number,
  reactionsJson: string
) =>
  runWrite(db, "update thread_entry set reactions = ? where id = ?", [
    reactionsJson,
    entryId,
  ]);
