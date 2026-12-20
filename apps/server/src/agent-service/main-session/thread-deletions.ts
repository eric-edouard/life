import type { Database } from "bun:sqlite";
import { rmSync } from "node:fs";

import { readPromptSuggestion } from "../../agent-service-reads/prompt-suggestion-read";
import { isQuietLineDeleted } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_PROMPT_SUGGESTION } from "../../core/paths";
import { deletionsNow } from "../../memory/corrections/corrections";
import { parseThreadEntryRef } from "../../memory/refs/refs";
import { blankThreadEntries } from "../store/thread-writes";

// His deletion on the Life thread: an entry a `deleted` correction names (`thread:<id>`, `deleteFromMemory`) is blanked
// in place by the agent service, the only writer of its store: words, answer, screen and its files' names emptied, `deleted_at` set, the row and its
// time kept. The thread hides it at read meanwhile (`readLifeConversation`). A quiet line a deletion names (`quiet:<assignment>@<rev>`)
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
  const count = db.transaction(() => blankThreadEntries(db, ids, quiet, at))();
  const stored = readPromptSuggestion();
  if (count > 0 || (stored !== null && ids.includes(stored.entry))) {
    rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
  }
  return count;
}
