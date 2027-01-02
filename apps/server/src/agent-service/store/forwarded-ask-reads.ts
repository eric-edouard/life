import type { Database } from "bun:sqlite";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { askFilePathOf, askFilesOf } from "../../agent-service-reads/ask-files";
import { isQuestionAskKey } from "../../agent-service-reads/open-questions";
import {
  currentSubjectOf,
  subjectCursorOf,
} from "../../agent-service-reads/requested-work";
import { shownEntryOf } from "../../agent-service-reads/thread-reads";
import { notDone, Refused } from "../../core/refused";
import { ownerWorkSince } from "../../core/settings";
import { ASK_TOLD } from "../../events/events";
import { hasDeletedSince } from "../../memory/corrections/corrections";
import { readLedgerAskById } from "../../memory/ledger/ledger-store";
import type { LedgerEntry } from "../../records/ledger-entry";
import { isSpokenOrForwardedOwnerAsk } from "../../records/ledger-entry";
import { MainSessionScreen } from "../../wire/main-session-wire";
import type { AgentService } from "./agent-service-writes";

// A told ask as the assignment that received it may read it (`assignments/forwarded-ask.ts` hands its words to a turn).

/** Where told ask `ask` was received (its `ask.told` event row, for any agent), or null before. */
export const forwardedAskReceiptOf = (db: Database, ask: string) =>
  db
    .query<{ assignment_id: string; rowid: number }, [string, string]>(
      "select assignment_id, rowid from event where name = ? and event_id = ?"
    )
    .get(ASK_TOLD, ask);

/**
 * The open assignment of an active agent that last took his words told to assignment `to` after it ended, or undefined.
 * Never one moved to a matter since, nor, in requests-only mode, one opened before `since`. The cross joins start from
 * the active agents: by event name, SQLite reads every ask ever told.
 */
export const openTakerOf = (db: Database, to: string, since = "1970-01-01") =>
  db
    .query<{ id: string }, [string, string, string]>(
      `select s.id from agent a cross join assignment s on s.agent_id = a.id cross join event e on e.assignment_id = s.id
       where a.status = 'active' and s.closed_at is null and s.matter_id is null and julianday(s.opened_at) >= julianday(?)
         and not exists (select 1 from cursor c where c.name = '${subjectCursorOf("")}' || s.id)
         and e.name = ? and json_extract(e.payload, '$.by.to') = ?
       order by e.rowid desc limit 1`
    )
    .get(since, ASK_TOLD, to)?.id;

/** Told ask ids received by assignment `assignmentId`, newest first. */
export const askIdsReceivedBy = (db: Database, assignmentId: string) =>
  db
    .query<{ event_id: string }, [string, string]>(
      "select event_id from event where assignment_id = ? and name = ? order by rowid desc"
    )
    .all(assignmentId, ASK_TOLD)
    .map((r) => r.event_id);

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

/** When he last gave assignment `id` words of his own (`handed_work`): after a Discard, they ask for a draft again. */
export const lastToldAtOf = (db: Database, id: string) =>
  db
    .query<{ at: string | null }, [string]>(
      "select max(handed_at) as at from handed_work where assignment_id = ?"
    )
    .get(id)?.at ?? undefined;

/** Stored screen JSON on `thread_entry` `entryId`, or null/undefined when absent. */
export const threadEntryScreenOf = (db: Database, entryId: number) =>
  db
    .query<{ screen: string | null }, [number]>(
      "select screen from thread_entry where id = ?"
    )
    .get(entryId)?.screen;

/** Whether thread entry `entryId` holds his tap on words Life wrote, never words of his own. */
export const isTappedEntry = (db: Database, entryId: number) =>
  isQuestionAskKey(
    db
      .query<{ askKey: string | null }, [number]>(
        "select ask_key as askKey from thread_entry where id = ?"
      )
      .get(entryId)?.askKey ?? null
  );

/** Whether thread entry `entryId` came from a pendant button press (its standing order approves no deletion and is never quoted as his own words). */
export const isPressEntry = (db: Database, entryId: number) =>
  db
    .query<{ ok: number }, [string]>(
      "select 1 as ok from cursor where name = ?"
    )
    .get(`thread_press:${entryId}`) !== null;

/** Whether thread entry `entryId` was sent through `ask_life` by a connected assistant (non-owner OAuth app). */
export const isAssistantEntry = (db: Database, entryId: number) =>
  db
    .query<{ ok: number }, [string]>(
      "select 1 as ok from cursor where name = ?"
    )
    .get(`thread_assistant:${entryId}`) !== null;

/** His screen as entry kept it with his ask (`openEntry` writes it), or nothing; its `title` is the open thing's, never his words. */
export const screenOf = (stored: string | null | undefined) => {
  if (stored === null || stored === undefined || stored === "") {
    return {};
  }
  const parsed: unknown = JSON.parse(stored);
  return { screen: MainSessionScreen.parse(parsed) };
};

/** His words the main session handed to one agent (`after.to`, an assignment); else a spoken ask. */
export const toldToOf = (a: LedgerEntry) =>
  typeof a.after.to === "string" ? a.after.to : undefined;

// A superseded ask remains on its original subject in the ledger. It is not an
// orphan to send to another worker, even when the intake is replayed.
export const isSuperseded = (
  db: AgentService["db"],
  to: string,
  a: LedgerEntry
): boolean =>
  ownerWorkSince() !== undefined &&
  (a.after.subjectRef !== currentSubjectOf(db, to)?.ref ||
    Date.parse(a.instruction?.at ?? a.at) < Date.parse(ownerWorkSince() ?? ""));

/**
 * His thread entry told ask `a` came from: `after.entry`, else, for an ask told before it was kept (28 Nov 2026), the
 * work `forwardOwnerAskToAgent` handed at the ask's own instant. ponytail: drop the second once no such ask stays open (from 2027).
 */
const entryOfAsk = (db: AgentService["db"], a: LedgerEntry) =>
  typeof a.after.entry === "number"
    ? a.after.entry
    : handedEntryOfAsk(db, String(a.after.to), a.at);

/**
 * His words through Ask Life that the main session told an agent (`forward_owner_ask_to_agent`), as that agent reads them through its
 * agent tool server (`read_forwarded_owner_ask`): only one received on assignment `s` (its `ask.told` event there). Verbatim, as data,
 * with his thread entry they came from (`entry`, for `read_assignment_origin_conversation`) and his screen then (`screen`), when kept,
 * the files he attached there (`files`, by path) and what Life added when it handed them on (`context`, its words, not his).
 */
export function readForwardedOwnerAsk(
  { db }: Pick<AgentService, "db">,
  s: Pick<AssignmentRow, "id">,
  ask: string
) {
  // The ledger destination may have closed. The agent receiving displaced work
  // must still be working on the subject on which it received this event.
  const receipt = forwardedAskReceiptOf(db, ask);
  if (
    receipt?.assignment_id !== s.id ||
    receipt.rowid <= (currentSubjectOf(db, s.id)?.event ?? 0)
  ) {
    throw notDone(`no told ask ${ask} was received here.`);
  }
  const a = readLedgerAskById(ask);
  if (
    !(
      a?.instruction &&
      isSpokenOrForwardedOwnerAsk(a) &&
      toldToOf(a) !== undefined
    ) ||
    isSuperseded(db, String(a.after.to), a)
  ) {
    throw notDone(`no told ask ${ask} was received here.`);
  }
  const entry = entryOfAsk(db, a);
  const asked = entry === undefined ? undefined : shownEntryOf(db, entry);
  if (entry !== undefined && !asked) {
    throw notDone(`no told ask ${ask} was received here.`);
  }
  const files =
    entry === undefined
      ? []
      : askFilesOf(db, entry).map(({ id, name, type }) => ({
          name,
          path: askFilePathOf(id),
          type,
        }));
  return {
    at: a.instruction.at,
    // Life's note names no sources, so anything he deleted since he asked hides it (`memory.md`): it may restate it.
    ...(typeof a.after.context === "string" &&
      !hasDeletedSince(new Date(asked?.asked_at ?? a.instruction.at)) && {
        context: a.after.context,
      }),
    entry,
    ...(files.length > 0 && { files }),
    // What was open on his screen as he asked: "it" or "this" in his words may be one of its refs.
    ...screenOf(
      entry === undefined ? undefined : threadEntryScreenOf(db, entry)
    ),
    // The matter the main session handed it on (`forward_owner_ask_to_agent` `matter`).
    matter: typeof a.after.matter === "string" ? a.after.matter : undefined,
    words: a.instruction.quote,
  };
}

/** Told ask `ask` as assignment `s` may read it, or undefined when it may not (deleted, superseded, an earlier subject's). */
export function forwardedOwnerAskOrNone(
  db: Database,
  s: Pick<AssignmentRow, "id">,
  ask: string
) {
  try {
    return readForwardedOwnerAsk({ db }, s, ask);
  } catch (error) {
    if (error instanceof Refused) {
      return undefined;
    }
    throw error;
  }
}
