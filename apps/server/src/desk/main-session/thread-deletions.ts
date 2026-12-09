import type { Database } from "bun:sqlite";
import { clock } from "../../core/clock";
import { isQuietLineDeleted } from "../../desk-store/thread-reads";
import { deletionsNow } from "../../memory/memory-files";
import { parseThreadEntryRef } from "../../memory/refs";

// His deletion on the Life thread: an entry a `deleted` correction names (`thread:<id>`, `deleteFromMemory`) is blanked
// in place by the desk, the only writer of its store: words, answer, screen and its files' names emptied, `deleted_at` set, the row and its
// time kept. The thread hides it at read meanwhile (`readThread`). A quiet line a deletion names (`quiet:<assignment>@<rev>`)
// is deleted the same way, hidden at read meanwhile (`quietLineOf`).

/** Every thread entry a deletion names, not yet blanked, blanked now; how many. Run on each tick and before an answer is written. */
export function blankDeletedThreadEntries(db: Database) {
  const ids = [...deletionsNow().refs].flatMap((r) => {
    const n = parseThreadEntryRef(r);
    return n === undefined ? [] : [n];
  });
  const blank = db.prepare(
    "update thread_entry set words = '', answer = '', screen = null, deleted_at = ? where id = ? and deleted_at is null"
  );
  // His files' names are his words too; the bytes go at the tick's sweep (`sweepAskFiles`).
  const unname = db.prepare(
    "update thread_entry_file set name = '' where entry_id = ?"
  );
  // A question the main session asked from it (`main_question`) holds his words too: it goes.
  const question = db.prepare("delete from main_question where entry = ?");
  // His yes to be told when Life work is live (`life_work_follow`): its line goes, never told.
  const follow = db.prepare(
    "update life_work_follow set what = '', told_at = coalesce(told_at, ?) where entry = ?"
  );
  const quiet = db
    .query<{ assignment_id: string; rev: string }, []>(
      "select assignment_id, rev from quiet_line"
    )
    .all()
    .filter(isQuietLineDeleted);
  const unquote = db.prepare(
    "delete from quiet_line where assignment_id = ? and rev = ?"
  );
  const at = clock().toISOString();
  return db.transaction(() => {
    for (const q of quiet) {
      unquote.run(q.assignment_id, q.rev);
    }
    return ids.reduce((n, id) => {
      question.run(id);
      follow.run(at, id);
      unname.run(id);
      return n + blank.run(at, id).changes;
    }, 0);
  })();
}
