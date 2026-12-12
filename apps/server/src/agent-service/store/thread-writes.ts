import type { Database } from "bun:sqlite";
import { runWrite, writing } from "./agent-service-writes";

// Store write transitions for `thread_entry`, `thread_entry_file`, `main_question`, `life_work_follow`,
// `life_work_handoff`, `t3_thread`, and deleted `quiet_line` revisions.
// Store functions never open their own `db.transaction(...)`; callers own transaction boundaries.

/** Inserts a new `thread_entry` and its `thread_entry_file` rows in order. Returns the new entry id. */
export function insertThreadEntryWithFiles(
  db: Database,
  e: {
    askedAt: string;
    files?: readonly { id: string; name: string; type: string }[];
    key: string | null;
    screen: string | null;
    words: string;
  }
) {
  const id = Number(
    runWrite(
      db,
      "insert into thread_entry (ask_key, asked_at, words, screen) values (?, ?, ?, ?)",
      [e.key, e.askedAt, e.words, e.screen]
    ).lastInsertRowid
  );
  for (const [position, f] of (e.files ?? []).entries()) {
    runWrite(
      db,
      "insert into thread_entry_file (entry_id, position, file_id, name, type) values (?, ?, ?, ?, ?)",
      [id, position, f.id, f.name, f.type]
    );
  }
  return id;
}

/** Inserts an agent late-reply `thread_entry` following `follows` while not deleted. Returns its id or null. */
export function insertLateReplyEntry(
  db: Database,
  e: {
    answer: string;
    assignmentId: string | null;
    at: string;
    follows: number;
    refs: readonly string[];
  }
) {
  const r = runWrite(
    db,
    "insert into thread_entry (asked_at, answer, refs, answered_at, follows, turn_id) select ?1, ?2, ?3, ?1, id, (select id from turn where assignment_id = ?5 and ended_at is null) from thread_entry where id = ?4 and deleted_at is null",
    [e.at, e.answer, JSON.stringify(e.refs), e.follows, e.assignmentId]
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

/** Writes an answer or error outcome onto non-deleted `thread_entry` `entryId`. */
export function recordThreadEntryOutcome(
  db: Database,
  entryId: number,
  outcome:
    | { answer: string; answeredAt: string; refs: readonly string[] }
    | { answeredAt: string | null; error: string }
) {
  if ("answer" in outcome) {
    runWrite(
      db,
      "update thread_entry set answer = ?, refs = ?, answered_at = ? where id = ? and deleted_at is null",
      [
        outcome.answer,
        JSON.stringify(outcome.refs),
        outcome.answeredAt,
        entryId,
      ]
    );
  } else {
    runWrite(
      db,
      "update thread_entry set error = ?, answered_at = ? where id = ? and deleted_at is null",
      [outcome.error, outcome.answeredAt, entryId]
    );
  }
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

/** Blanks deleted thread entries, file names, linked questions/follows, and deleted quiet lines. Returns count of newly blanked entries. */
export function blankThreadEntries(
  db: Database,
  ids: readonly number[],
  quietLines: readonly { assignment_id: string; rev: string }[],
  at: string
) {
  return writing(db, () => {
    const blank = db.prepare(
      "update thread_entry set words = '', answer = '', screen = null, deleted_at = ? where id = ? and deleted_at is null"
    );
    const unname = db.prepare(
      "update thread_entry_file set name = '' where entry_id = ?"
    );
    const question = db.prepare("delete from main_question where entry = ?");
    const follow = db.prepare(
      "update life_work_follow set what = '', told_at = coalesce(told_at, ?) where entry = ?"
    );
    const unquote = db.prepare(
      "delete from quiet_line where assignment_id = ? and rev = ?"
    );
    for (const q of quietLines) {
      unquote.run(q.assignment_id, q.rev);
    }
    return ids.reduce((n, id) => {
      question.run(id);
      follow.run(at, id);
      unname.run(id);
      return n + blank.run(at, id).changes;
    }, 0);
  });
}

/** Deletes expired `main_question` rows and returns their ids. */
export const pruneSettledMainQuestions = (db: Database) =>
  writing(db, () =>
    db
      .query<{ id: string }, []>(
        `delete from main_question where
        exists (select 1 from assignment s where s.id = main_question.assignment_id and s.closed_at is not null)
        or exists (select 1 from event e where e.assignment_id = main_question.assignment_id and e.event_id = main_question.id and (e.consumed_at is not null or e.dropped_at is not null))
        or exists (select 1 from turn t where t.assignment_id = main_question.assignment_id and t.started_at >= main_question.asked_at and t.begun_at is not null and t.ended_at is not null and (t.outcome is null or t.outcome not in ('cut', 'failed')))
      returning id`
      )
      .all()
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

/** Records a `life_work_follow` subscription once per `id`. */
export const upsertLifeWorkFollow = (
  db: Database,
  f: { askedAt: string; entry: number; id: string; what: string }
) =>
  runWrite(
    db,
    "insert into life_work_follow (id, what, entry, asked_at) values (?, ?, ?, ?) on conflict (id) do nothing",
    [f.id, f.what, f.entry, f.askedAt]
  );

/** Marks `life_work_follow` `id` as told at `at`. */
export const markLifeWorkFollowTold = (db: Database, id: string, at: string) =>
  runWrite(db, "update life_work_follow set told_at = ? where id = ?", [
    at,
    id,
  ]);

/** Records an initial unconfirmed `life_work_handoff` row before sending to T3. */
export const insertLifeWorkHandoff = (
  db: Database,
  h: { error: string; handedAt: string; key: string; thread: string }
) =>
  runWrite(
    db,
    "insert into life_work_handoff (key, thread, handed_at, error) values (?, ?, ?, ?)",
    [h.key, h.thread, h.handedAt, h.error]
  );

/** Sets or clears `error` on `life_work_handoff` `key`. */
export const setLifeWorkHandoffError = (
  db: Database,
  key: string,
  error: string | null
) =>
  runWrite(db, "update life_work_handoff set error = ? where key = ?", [
    error,
    key,
  ]);

/** Records a send to an assignment's T3 thread (update existing or insert/replace new thread). */
export function recordT3ThreadSend(
  db: Database,
  t:
    | { assignmentId: string; sentAt: string; sentTurn: number | null }
    | {
        assignmentId: string;
        link: string;
        sentAt: string;
        sentTurn: number | null;
        threadId: string;
      }
) {
  if ("threadId" in t) {
    runWrite(
      db,
      "insert or replace into t3_thread (assignment_id, thread_id, link, sent_at, sent_turn) values (?, ?, ?, ?, ?)",
      [t.assignmentId, t.threadId, t.link, t.sentAt, t.sentTurn]
    );
  } else {
    runWrite(
      db,
      "update t3_thread set sent_at = ?, sent_turn = ? where assignment_id = ?",
      [t.sentAt, t.sentTurn, t.assignmentId]
    );
  }
}

/** Stamps `taken_at` on `t3_thread` for `assignmentId`. */
export const markT3ThreadTaken = (
  db: Database,
  assignmentId: string,
  takenAt: string
) =>
  runWrite(db, "update t3_thread set taken_at = ? where assignment_id = ?", [
    takenAt,
    assignmentId,
  ]);

/** Records the last seen T3 thread state digest on `t3_thread`. */
export const updateT3ThreadSeen = (
  db: Database,
  assignmentId: string,
  seen: string
) =>
  runWrite(db, "update t3_thread set seen = ? where assignment_id = ?", [
    seen,
    assignmentId,
  ]);
