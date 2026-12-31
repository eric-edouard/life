import type { Database } from "bun:sqlite";

import { z } from "zod";

import { readCursor } from "../../agent-service-reads/agent-service-read";
import { reminderPushIdOf } from "../../agent-service-reads/reminder-reads";
import {
  SPOKEN_KEY,
  threadPushIdOf,
} from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { requestedWorkSince } from "../../core/settings";
import { runWrite, writing } from "./agent-service-writes";
import { oweRemovals, oweThreadPush } from "./thread-push-queue";

// Store write transitions for `thread_entry`, `thread_entry_file`, `main_question`, and deleted `quiet_line` revisions.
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
export const markPartlyUnconfirmed = (db: Database, id: number) =>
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

/** When he tapped the Stop that spent ask key `key`, if one did. */
export const askKeySpentAt = (db: Database, key: string) =>
  db
    .query<{ value: string }, [string]>(
      "select value from cursor where name = ?"
    )
    .get(askKeySpentCursorOf(key))?.value;

/** Marks the press in `thread_entry` `id` as made while the pendant was paused. */
export const markPendantPaused = (db: Database, id: number) =>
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
export const markLiveVoiceInput = (db: Database, id: number) =>
  runWrite(db, "insert or replace into cursor (name, value) values (?, ?)", [
    `thread_live_voice:${id}`,
    "1",
  ]);

/** What `isRequestClosed` and `requestSendHoldOf` read of `thread_entry` `id`: its closed, unconfirmed and live-voice marks, wake and ask key. */
export const requestCloseOf = (db: Database, id: number) =>
  db
    .query<
      {
        askKey: string | null;
        isLiveVoice: number;
        isMarked: number;
        isPartlyUnconfirmed: number;
        wakeStart: string | null;
      },
      [number]
    >(
      "select ask_key as askKey, wake_start as wakeStart, closed.name is not null as isMarked, unconfirmed.name is not null as isPartlyUnconfirmed, live_voice.name is not null as isLiveVoice from thread_entry left join cursor closed on closed.name = 'thread_request_closed:' || thread_entry.id left join cursor unconfirmed on unconfirmed.name = 'thread_partly_unconfirmed:' || thread_entry.id left join cursor live_voice on live_voice.name = 'thread_live_voice:' || thread_entry.id where id = ?"
    )
    .get(id);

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

/** The `ask_key` of a live (non-deleted) `thread_entry`, or null. */
export const readLiveEntryAskKey = (db: Database, id: number) =>
  db
    .query<{ ask_key: string | null }, [number]>(
      "select ask_key from thread_entry where id = ? and deleted_at is null"
    )
    .get(id)?.ask_key ?? null;

/** Inserts an agent late-reply `thread_entry` following `follows` while not deleted. Returns its id or null. */
export function insertLateReplyEntry(
  db: Database,
  e: {
    answer: string;
    assignmentId: string | null;
    at: string;
    follows: number;
    kind?: string | null;
    refs: readonly string[];
  }
) {
  const r = runWrite(
    db,
    "insert into thread_entry (asked_at, answer, refs, answered_at, follows, kind, turn_id) select ?1, ?2, ?3, ?1, id, ?6, (select id from turn where assignment_id = ?5 and ended_at is null) from thread_entry where id = ?4 and deleted_at is null",
    [
      e.at,
      e.answer,
      JSON.stringify(e.refs),
      e.follows,
      e.assignmentId,
      e.kind ?? null,
    ]
  );
  return r.changes > 0 ? Number(r.lastInsertRowid) : null;
}

/** Inserts a `thread_entry` of Life's own that answers no words of his (`words` and `follows` null), on a message and its matter (`noticesOf`) or on none. Returns its id. */
export const insertNoticeEntry = (
  db: Database,
  e: {
    answer: string;
    at: string;
    refs: [] | [message: string, matter: string];
  }
) =>
  Number(
    runWrite(
      db,
      "insert into thread_entry (asked_at, answer, refs, answered_at) values (?1, ?2, ?3, ?1)",
      [e.at, e.answer, JSON.stringify(e.refs)]
    ).lastInsertRowid
  );

/** Inserts Life's first message as the thread entry it is (`kind`; `words` and `follows` null), on the records it names. */
export const insertFirstMessageEntry = (
  db: Database,
  e: { answer: string; at: string; refs: readonly string[] }
) =>
  runWrite(
    db,
    "insert into thread_entry (asked_at, answer, refs, answered_at, kind) values (?1, ?2, ?3, ?1, 'first_message')",
    [e.at, e.answer, JSON.stringify(e.refs)]
  );

/**
 * Inserts what Life tells him now as a thread entry (`kind` `told_now`; `words` and `follows` null). `key` names each
 * record at the state it was told (`told:<ref>:<digest>+…`), so none is told twice at one state. Returns the entry's id.
 */
export const insertToldNowEntry = (
  db: Database,
  e: { answer: string; at: string; key: string; refs: readonly string[] }
) =>
  Number(
    runWrite(
      db,
      "insert into thread_entry (ask_key, asked_at, answer, refs, answered_at, kind) values (?1, ?2, ?3, ?4, ?2, 'told_now')",
      [e.key, e.at, e.answer, JSON.stringify(e.refs)]
    ).lastInsertRowid
  );

/** Structured metadata for a `peer_direct` thread entry so clients render without parsing untrusted prose. */
export interface PeerDirectMeta {
  asked?: string;
  peerId: string;
  peerName: string;
  replied: string;
}

/**
 * Inserts a Peer Link thread entry (`kind` `peer_direct` | `peer_reply` | `peer_send_failed`; never `told_now`, so
 * untrusted peer text never leaks into `life-first-message.v6`'s `told` input). Returns the entry's id.
 */
export function insertPeerEntry(
  db: Database,
  e: {
    answer: string;
    at: string;
    key: string;
    kind: "peer_direct" | "peer_reply" | "peer_send_failed";
    peerDirect?: PeerDirectMeta;
    refs: readonly string[];
  }
) {
  return writing(db, () => {
    const id = Number(
      runWrite(
        db,
        "insert into thread_entry (ask_key, asked_at, answer, refs, answered_at, kind) values (?1, ?2, ?3, ?4, ?2, ?5)",
        [e.key, e.at, e.answer, JSON.stringify(e.refs), e.kind]
      ).lastInsertRowid
    );
    if (e.peerDirect !== undefined) {
      runWrite(
        db,
        "insert or replace into cursor (name, value) values (?, ?)",
        [`peer_direct:${id}`, JSON.stringify(e.peerDirect)]
      );
    }
    return id;
  });
}

/**
 * Inserts what a voice answered him without asking Life (`kind` `voice_exchange`): `words` stays null, so no reader takes
 * what he said for an ask, a consent or a quote; it is kept beside, as data. Once a `key`. What the voice said is a
 * provider's text: its code fences go, so none of Life's own blocks (a question, a page) can come from it.
 */
export function insertVoiceExchangeEntry(
  db: Database,
  e: { at: string; heard: string; key: string; said: string }
) {
  const said = e.said.replaceAll(/[`~]{3,}/g, "").trim();
  if (said === "") return;
  writing(db, () => {
    const added = runWrite(
      db,
      "insert or ignore into thread_entry (ask_key, asked_at, answer, answered_at, kind) values (?1, ?2, ?3, ?2, 'voice_exchange')",
      [e.key, e.at, said]
    );
    if (added.changes > 0) {
      runWrite(
        db,
        "insert or replace into cursor (name, value) values (?, ?)",
        [`voice_exchange:${added.lastInsertRowid}`, e.heard]
      );
    }
  });
}

/** Inserts the one line that Life can't judge reminder `e.reminder` now (`tellUnchecked`): once a `key`. */
export const insertReminderUncheckedEntry = (
  db: Database,
  e: { answer: string; at: string; key: string; reminder: string }
) =>
  runWrite(
    db,
    "insert or ignore into thread_entry (ask_key, asked_at, answer, refs, answered_at) values (?1, ?2, ?3, ?4, ?2)",
    [e.key, e.at, e.answer, JSON.stringify([e.reminder])]
  );

/** Inserts one main-thread notice for a computer update (`host_update:<target>`): once per target version, no push. */
export const insertHostUpdateNoticeEntry = (
  db: Database,
  e: { answer: string; at: string; key: string }
) =>
  runWrite(
    db,
    "insert or ignore into thread_entry (ask_key, asked_at, answer, refs, answered_at) values (?1, ?2, ?3, '[]', ?2)",
    [e.key, e.at, e.answer]
  ).changes > 0;

/** Whether a `thread_entry` with `ask_key = key` already exists (used for `host_updated:<from>><to>` idempotency). */
export const hasHostUpdatedEntry = (db: Database, key: string): boolean =>
  db
    .query<{ id: number }, [string]>(
      "select id from thread_entry where ask_key = ? limit 1"
    )
    .get(key) !== null;

/** Inserts one main-thread message for a completed computer update (`host_updated:<from>><to>`): once per transition. */
export function insertHostUpdatedEntry(
  db: Database,
  e: { answer: string; at: string; key: string; refs?: readonly string[] }
): number | null {
  const r = runWrite(
    db,
    "insert or ignore into thread_entry (ask_key, asked_at, answer, refs, answered_at, kind) values (?1, ?2, ?3, ?4, ?2, 'host_updated')",
    [e.key, e.at, e.answer, JSON.stringify(e.refs ?? [])]
  );
  return r.changes > 0 ? Number(r.lastInsertRowid) : null;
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

/**
 * The notifications that show entry `id`, not yet blanked: the reminder's whose ring it is, whatever his deletion hides
 * of it; else its own and each ask's its answer was shared with.
 */
const pushIdsShowing = (db: Database, id: number) => {
  const ring = db
    .query<{ id: string }, [number]>(
      "select reminder.id from reminder join thread_entry on thread_entry.id = entry_id where entry_id = ? and thread_entry.deleted_at is null"
    )
    .get(id);
  return ring
    ? [reminderPushIdOf(ring.id)]
    : db
        .query<{ id: number }, [number]>(
          `select id from thread_entry where id = ?1 and deleted_at is null
           union select shared.id from thread_entry holder join thread_entry shared
             on shared.turn_id = holder.turn_id and shared.id > holder.id
             where holder.id = ?1 and holder.deleted_at is null and coalesce(holder.answer, '') != ''
               and holder.follows is null and shared.follows is null and shared.answered_at is not null
               and shared.error is null and coalesce(shared.answer, '') = ''`
        )
        .all(id)
        .map((e) => threadPushIdOf(e.id));
};

/**
 * Blanks deleted thread entries, file names, linked questions, and deleted quiet lines, and owes his phones the removal
 * of what showed them (`main-session/thread-pushes.ts` sends it). Returns count of newly blanked entries.
 */
export function blankThreadEntries(
  db: Database,
  ids: readonly number[],
  quietLines: readonly { assignment_id: string; rev: string }[],
  at: string
) {
  return writing(db, () => {
    const readEntry = db.prepare<{ acts: string; refs: string }, [number]>(
      "select acts, refs from thread_entry where id = ? and deleted_at is null"
    );
    const blank = db.prepare(
      "update thread_entry set words = '', answer = '', acts = '[]', refs = ?, screen = null, deleted_at = ? where id = ? and deleted_at is null"
    );
    const clearProgress = db.prepare("delete from cursor where name = ?");
    const unname = db.prepare(
      "update thread_entry_file set name = '' where entry_id = ?"
    );
    const question = db.prepare("delete from main_question where entry = ?");
    // What is owed or came on work handed on from it goes with it: no result is told or read after his deletion.
    const unowe = db.prepare(
      "delete from cursor where name >= ?1 || ':' and name < ?1 || ';'"
    );
    const unquote = db.prepare(
      "delete from quiet_line where assignment_id = ? and rev = ?"
    );
    oweRemovals(
      db,
      ids.flatMap((id) => pushIdsShowing(db, id)),
      at
    );
    for (const q of quietLines) {
      unquote.run(q.assignment_id, q.rev);
    }
    return ids.reduce((n, id) => {
      const cur = readEntry.get(id);
      const keptRefs = (() => {
        if (cur === null) {
          return "[]";
        }
        const refs = parseJsonWith(
          cur.refs,
          z.array(z.string()),
          "thread entry refs"
        );
        const cardIds = parseJsonWith(
          cur.acts,
          z.array(z.object({ requestForOwner: z.string().optional() })),
          "thread entry acts"
        ).flatMap((a) =>
          a.requestForOwner !== undefined ? [a.requestForOwner] : []
        );
        return JSON.stringify([...new Set([...refs, ...cardIds])]);
      })();
      clearProgress.run(`thread_progress:${id}`);
      clearProgress.run(`peer_direct:${id}`);
      clearProgress.run(`voice_exchange:${id}`);
      // `thread_speech_start` stays, like `wake_start`: without it a deleted follow-up reads as its wake cancelled.
      question.run(id);
      unowe.run(`work:${id}`);
      unname.run(id);
      return n + blank.run(keptRefs, at, id).changes;
    }, 0);
  });
}

/** Deletes expired `main_question` rows and returns their ids. */
export const pruneSettledMainQuestions = (db: Database) =>
  writing(db, () =>
    db
      .query<{ id: string }, [string]>(
        `delete from main_question where
        exists (select 1 from assignment s where s.id = main_question.assignment_id and s.closed_at is not null)
        or exists (select 1 from event e where e.assignment_id = main_question.assignment_id and e.event_id = main_question.id and (e.consumed_at is not null or e.dropped_at is not null))
        or exists (select 1 from turn t where (?1 = '' or julianday(main_question.asked_at) >= julianday(?1)) and t.assignment_id = main_question.assignment_id and t.started_at >= main_question.asked_at and t.begun_at is not null and t.ended_at is not null and (t.outcome is null or t.outcome not in ('cut', 'failed')))
      returning id`
      )
      .all(requestedWorkSince() ?? "")
  );

/** Inserts a pending `main_question` row. */
export const insertMainQuestion = (
  db: Database,
  q: {
    askedAt: string;
    assignmentId: string;
    entry: number | null;
    id: string;
    words: string;
  }
) =>
  runWrite(
    db,
    "insert into main_question (id, assignment_id, asked_at, entry, words) values (?, ?, ?, ?, ?)",
    [q.id, q.assignmentId, q.askedAt, q.entry, q.words]
  );

/** Stamps `read_at` on `main_question` `id` once. */
export const markMainQuestionRead = (db: Database, id: string, at: string) =>
  runWrite(
    db,
    "update main_question set read_at = coalesce(read_at, ?) where id = ?",
    [at, id]
  );

/** Deletes `main_question` `id`. Returns number of deleted rows. */
export const deleteMainQuestion = (db: Database, id: string) =>
  runWrite(db, "delete from main_question where id = ?", [id]).changes;

/** Most recent root `thread_entry` row (`follows is null`), or null when none exists. */
export const latestRootThreadEntryOf = (db: Database) =>
  db
    .query<
      {
        answered_at: string | null;
        deleted_at: string | null;
        id: number;
        turn_id: number | null;
      },
      []
    >(
      "select id, turn_id, answered_at, deleted_at from thread_entry where follows is null and kind is null order by id desc limit 1"
    )
    .get();

/** Tapped wake `thread_entry` rows asked at or after `sinceIso` (deleted entries included). */
export const tappedWakeEntriesSinceOf = (db: Database, sinceIso: string) =>
  db
    .query<
      {
        askedAt: string;
        id: number;
        isCancelled: number;
        sentAt: string | null;
        speechStart: string | null;
        wakeStart: string;
      },
      [string]
    >(
      "select id, wake_start as wakeStart, wake_sent_at as sentAt, speech.value as speechStart, asked_at as askedAt, ((deleted_at is not null and words = '') or kind = 'wake_dismissed') as isCancelled from thread_entry left join cursor speech on speech.name = 'thread_speech_start:' || thread_entry.id where wake_start is not null and asked_at >= ? order by isCancelled desc, id desc"
    )
    .all(sinceIso);

/** `thread_entry` rows with `asked_at` in `[fromIso, toIso]` inclusive (deleted entries included). */
export const threadEntriesAskedBetweenOf = (
  db: Database,
  fromIso: string,
  toIso: string
) =>
  db
    .query<
      {
        askKey: string | null;
        askedAt: string;
        id: number;
        isCancelled: number;
        sentAt: string | null;
        speechStart: string | null;
        wakeStart: string | null;
      },
      [string, string]
    >(
      "select id, ask_key as askKey, asked_at as askedAt, wake_start as wakeStart, wake_sent_at as sentAt, speech.value as speechStart, ((deleted_at is not null and words = '') or kind = 'wake_dismissed') as isCancelled from thread_entry left join cursor speech on speech.name = 'thread_speech_start:' || thread_entry.id where asked_at >= ? and asked_at <= ?"
    )
    .all(fromIso, toIso);

/** What an ask's Live Activity reads of its entry `id` (not deleted). */
export const liveActivityThreadEntryOf = (db: Database, id: number) =>
  db
    .query<
      {
        answer: string | null;
        answered_at: string | null;
        asked_at: string;
        ask_key: string | null;
        error: string | null;
        id: number;
        refs: string;
        turn_id: number | null;
        words: string | null;
      },
      [number]
    >(
      "select id, ask_key, asked_at, words, answer, answered_at, error, refs, turn_id from thread_entry where id = ? and deleted_at is null"
    )
    .get(id);

/** The stored rows of the live activities: the cursors named from `prefix` on. */
export const liveActivityRowsOf = (db: Database, prefix: string) =>
  db
    .query<{ name: string; value: string }, [string]>(
      "select name, value from cursor where name glob ?1 || '*' order by name"
    )
    .all(prefix);
