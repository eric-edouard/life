import type { Database } from "bun:sqlite";

import { ASK_TOLD } from "../../events/events";

// Store reads for forwarded owner asks (`assignments/forwarded-ask.ts`).

/** Where told ask `ask` was received (its `ask.told` event row, for any agent), or null before. */
export const forwardedAskReceiptOf = (db: Database, ask: string) =>
  db
    .query<{ assignment_id: string; rowid: number }, [string, string]>(
      "select assignment_id, rowid from event where name = ? and event_id = ?"
    )
    .get(ASK_TOLD, ask);

/** Thread entry id recorded in `handed_work` when `assignmentId` received handed work at `handedAt`. */
export const handedEntryOfAsk = (
  db: Database,
  assignmentId: string,
  handedAt: string
) =>
  db
    .query<{ entryId: number }, [string, string]>(
      "select entry_id as entryId from handed_work where assignment_id = ? and handed_at = ?"
    )
    .get(assignmentId, handedAt)?.entryId;

/** Stored screen JSON on `thread_entry` `entryId`, or null/undefined when absent. */
export const threadEntryScreenOf = (db: Database, entryId: number) =>
  db
    .query<{ screen: string | null }, [number]>(
      "select screen from thread_entry where id = ?"
    )
    .get(entryId)?.screen;
