import type { Database } from "bun:sqlite";
import { clock } from "../../core/clock";
import { isQuietLineDeleted } from "../../desk-store/thread-reads";
import { deletionsNow } from "../../memory/corrections/corrections";
import { parseThreadEntryRef } from "../../memory/refs/refs";
import { blankDeletedThreadEntriesRows } from "../store/thread-writes";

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
  const quiet = db
    .query<{ assignment_id: string; rev: string }, []>(
      "select assignment_id, rev from quiet_line"
    )
    .all()
    .filter(isQuietLineDeleted);
  const at = clock().toISOString();
  return db.transaction(() =>
    blankDeletedThreadEntriesRows(db, ids, quiet, at)
  )();
}
