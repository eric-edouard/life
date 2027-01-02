import type { Database } from "bun:sqlite";
import { rmSync } from "node:fs";

import { readPromptSuggestion } from "../../agent-service-reads/prompt-suggestion-read";
import {
  isGoneOf,
  isQuietLineDeleted,
  unblankedDeletedRefEntryIdsOf,
} from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { readFileStamp } from "../../core/file-stamp";
import { AGENT_SERVICE_PROMPT_SUGGESTION } from "../../core/paths";
import { deletionsNow } from "../../memory/corrections/corrections";
import { parseThreadEntryRef } from "../../memory/refs/refs";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { blankThreadEntries } from "../store/thread-writes";

// His deletion on the Life thread: an entry a `deleted` correction names (`thread:<id>`, `deleteFromMemory`) or whose
// cited `refs` hold a deleted ref is blanked in place by the agent service, the only writer of its store: words, answer,
// screen and its files' names emptied, `deleted_at` set, the row and its time kept. The thread hides it at read
// meanwhile (`readLifeConversation`). A quiet line a deletion names (`quiet:<assignment>@<rev>`) is deleted the same
// way, hidden at read meanwhile (`quietLineOf`).

/** Per store, the corrections file stamp and max `thread_entry.id` last swept cleanly outside a transaction. */
const lastSweeps = new WeakMap<
  Database,
  { correctionsStamp: string; maxId: number }
>();

const isDeletedEntry = (
  db: Database,
  entryId: number,
  gone: ReadonlySet<string>
): boolean => {
  if (gone.has(`thread:${entryId}`)) {
    return true;
  }
  const row = db
    .query<{ deleted_at: string | null; refs: string }, [number]>(
      "select deleted_at, refs from thread_entry where id = ?"
    )
    .get(entryId);
  if (row === null) {
    return false;
  }
  return (
    row.deleted_at !== null ||
    (row.refs !== "[]" && isGoneOf(gone, { id: entryId, refs: row.refs }))
  );
};

/** Every thread entry a deletion names (directly or through its cited `refs`), not yet blanked, blanked now; how many. Run on each tick and before an answer is written. */
export function blankDeletedThreadEntries(db: Database) {
  const gone = deletionsNow().refs;
  if (gone.size === 0) {
    return 0;
  }
  const correctionsStamp = JSON.stringify(readFileStamp(CORRECTIONS) ?? null);
  const maxId =
    db
      .query<{ id: number | null }, []>(
        "select max(id) as id from thread_entry"
      )
      .get()?.id ?? 0;
  const last = lastSweeps.get(db);
  const isIdle =
    last !== undefined &&
    last.correctionsStamp === correctionsStamp &&
    last.maxId === maxId;
  let count = 0;
  if (!isIdle) {
    const direct = [...gone].flatMap((r) => {
      const n = parseThreadEntryRef(r);
      return n === undefined ? [] : [n];
    });
    const refMatched = unblankedDeletedRefEntryIdsOf(db, gone);
    const ids = [...new Set([...direct, ...refMatched])];
    const quiet = db
      .query<{ assignment_id: string; rev: string }, []>(
        "select assignment_id, rev from quiet_line"
      )
      .all()
      .filter(isQuietLineDeleted);
    if (ids.length > 0 || quiet.length > 0) {
      const at = clock().toISOString();
      count = db.transaction(() => blankThreadEntries(db, ids, quiet, at))();
    }
    if (!db.inTransaction) {
      lastSweeps.set(db, { correctionsStamp, maxId });
    }
  }
  const stored = readPromptSuggestion();
  if (
    count > 0 ||
    (stored !== null && isDeletedEntry(db, stored.entry, gone))
  ) {
    rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
  }
  return count;
}
