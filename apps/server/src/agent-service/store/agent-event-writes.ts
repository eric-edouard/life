import type { Database } from "bun:sqlite";

import { z } from "zod";

import { readCursor } from "../../agent-service-reads/agent-service-read";
import type { HandedKind } from "../../agent-service-reads/agent-service-turn-reads";
import { HANDED_KINDS } from "../../agent-service-reads/agent-service-turn-reads";
import type { HandedRecord } from "../../agent-service-reads/handed-work-reads";
import { handedRecordName } from "../../agent-service-reads/handed-work-reads";
import { handedCountOf } from "../../agent-service-reads/turn-event-reads";
import type { WakeEventName } from "../../agent-service-reads/wake-policy";
import { clock } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { log } from "../../core/log";
import { ASK_TOLD, requestAnswerEventMatchOf } from "../../events/events";
import type { LedgerEntry } from "../../records/ledger-entry";
import type { AgentService } from "./agent-service-writes";
import { runWrite, saveCursor, writing } from "./agent-service-writes";

// Store write transitions for queued wake `event` rows, spoken/told ask intake cursors, and `handed_work` records.

/**
 * The agent service's cursor over the ledger for his spoken and told asks (`agent-service/main-session/spoken-and-told-ask-intake.ts`): how many lines it has read, and
 * the asks read that still wait for a place (`waiting`), so one that waits never holds the scan.
 */
const SPOKEN_AND_TOLD_ASKS_CURSOR = "spoken-asks"; // the stored key keeps its old name
interface SpokenAndForwardedOwnerAsksCursor {
  line: number;
  waiting: string[];
}
const SpokenAndForwardedOwnerAsksCursorSchema = z.object({
  line: z.number(),
  waiting: z.array(z.string()),
});
export const readSpokenAndForwardedOwnerAsksCursor = (
  db: Database
): SpokenAndForwardedOwnerAsksCursor =>
  parseJsonWith(
    readCursor(db, SPOKEN_AND_TOLD_ASKS_CURSOR) ?? '{"line":0,"waiting":[]}',
    SpokenAndForwardedOwnerAsksCursorSchema,
    SPOKEN_AND_TOLD_ASKS_CURSOR
  );
export const saveSpokenAndForwardedOwnerAsksCursor = (
  db: Database,
  c: SpokenAndForwardedOwnerAsksCursor
) => saveCursor(db, SPOKEN_AND_TOLD_ASKS_CURSOR, JSON.stringify(c));

/**
 * Gives back what assignment `id` received from an intake and never handed to a turn (its agent finished, or its first
 * turn never began, while one came): his told asks (`ask.told`). Their receipts (the event rows) go, and the
 * intake takes them again on its next tick, for an agent that will read them: the told asks join the asks that wait.
 * In the caller's transaction.
 */
export function giveBackUnclaimedToldAsks(db: Database, id: string) {
  const back = writing(db, () =>
    db
      .query<{ event_id: string }, [string, string]>(
        `delete from event where assignment_id = ? and name = ? and ${handedCountOf("event")} = 0 and consumed_at is null and dropped_at is null returning event_id`
      )
      .all(id, ASK_TOLD)
  );
  const asks = back.map((e) => e.event_id);
  if (asks.length > 0) {
    const c = readSpokenAndForwardedOwnerAsksCursor(db);
    saveSpokenAndForwardedOwnerAsksCursor(db, {
      ...c,
      waiting: [...new Set([...c.waiting, ...asks])],
    });
  }
}

/**
 * Queues `wakes` (one event each) as `name`, each only once per agent: an event already queued for any assignment of
 * the wake's agent, consumed, dropped or closed, is never queued for another (a poll read again after a restart, or
 * after the assignment it went to closed, wakes no sibling). Each reminder of his hears it on its own. The one boundary every poll queues through.
 */
export function queue(
  db: AgentService["db"],
  name: WakeEventName,
  wakes: { assignment: string; eventId: string; payload: unknown }[]
) {
  for (const w of wakes) {
    const { changes } = runWrite(
      db,
      "insert or ignore into event (assignment_id, event_id, name, payload, received_at) select ?1, ?2, ?3, ?4, ?5 where exists (select 1 from assignment where id = ?1 and closed_at is null) and ((select reminder_id from assignment where id = ?1) is not null or not exists (select 1 from event e join assignment s on s.id = e.assignment_id where e.event_id = ?2 and s.agent_id = (select agent_id from assignment where id = ?1)))",
      [
        w.assignment,
        w.eventId,
        name,
        JSON.stringify(w.payload),
        clock().toISOString(),
      ]
    );
    if (changes > 0) {
      log("agent-service.queued", {
        assignment: w.assignment,
        event: name,
        eventId: w.eventId,
      });
    }
  }
}

/**
 * Deletes unconsumed/undropped `requestForOwner.answered` rows of request `requestId` other than `keepEventId` (returning affected
 * `assignment_id`s): shared by `stopWithdrawn` and `pollAnswers`.
 */
export function deleteStaleRequestAnswers(
  db: AgentService["db"],
  requestId: string,
  keepEventId = ""
) {
  const { base, glob } = requestAnswerEventMatchOf(requestId);
  return writing(db, () =>
    db
      .query<{ assignment_id: string }, [string, string, string]>(
        "delete from event where (event_id = ?1 or event_id glob ?2) and event_id <> ?3 and consumed_at is null and dropped_at is null returning assignment_id"
      )
      .all(base, glob, keepEventId)
  );
}

/**
 * Work handed on from his thread entry `entry` to `assignment` (`handed_work`) and the record of its result, both kept
 * by its told ask `ask`: the same ask again changes nothing, and nothing is owed on an entry he deleted. The one
 * writer of `handed_work`.
 */
export const recordHandedWork = (
  db: Database,
  {
    ask,
    assignment,
    at,
    entry,
    kind,
    reportsTo,
  }: {
    ask: string;
    assignment: string;
    at: string;
    entry: number;
    kind: HandedKind;
    reportsTo?: string;
  }
): void =>
  writing(db, () => {
    const { changes } = runWrite(
      db,
      `insert or ignore into handed_work (ask, entry_id, assignment_id, kind, handed_at) select ?1, ?2, ?3, ?4, ?5
        where not exists (select 1 from thread_entry where id = ?2 and deleted_at is not null)`,
      [ask, entry, assignment, kind, at]
    );
    if (changes > 0) {
      const record: HandedRecord = {
        ask,
        ...(reportsTo !== undefined && { reportsTo }),
      };
      saveCursor(db, handedRecordName(entry, ask), JSON.stringify(record));
    }
  });

/**
 * The work told ask `a` handed on (`forward_owner_ask_to_agent`: his thread entry and its kind, `after.entry` and `after.kind`, kept with
 * the ask): written by `forwardOwnerAskToAgent` at once and again by the intake when it queues the ask, so a crash between the ledger
 * and the store loses nothing. An ask from before they were kept writes nothing.
 */
export function recordToldWork(db: Database, a: LedgerEntry) {
  const { entry, kind, reportsTo, to } = a.after;
  if (typeof entry === "number" && typeof to === "string") {
    recordHandedWork(db, {
      ask: a.id,
      assignment: to,
      at: a.at,
      entry,
      kind: HANDED_KINDS.find((x) => x === kind) ?? "other",
      ...(typeof reportsTo === "string" && { reportsTo }),
    });
  }
}
