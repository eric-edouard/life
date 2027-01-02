import type { Database } from "bun:sqlite";

import { z } from "zod";

import { reminderPushIdOf } from "../../agent-service-reads/reminder-reads";
import { threadPushIdOf } from "../../agent-service-reads/thread-reads";
import { parseJsonWith } from "../../core/json";
import { requestedWorkSince } from "../../core/settings";
import { runWrite, writing } from "./agent-service-writes";
import { oweRemovals } from "./thread-push-queue";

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
