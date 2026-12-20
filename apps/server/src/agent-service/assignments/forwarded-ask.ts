import type {
  AssignmentRow,
  EventRow,
} from "../../agent-service-reads/agent-service-read";
import { currentSubjectOf } from "../../agent-service-reads/requested-work";
import { asDataOf } from "../../core/data-tag";
import { notDone, Refused } from "../../core/refused";
import { ownerWorkSince } from "../../core/settings";
import { ASK_TOLD } from "../../events/events";
import { shownEntryOf } from "../../host/owner-requests/life-thread";
import { readLedgerAskById } from "../../memory/ledger/ledger-store";
import type { LedgerEntry } from "../../records/ledger-entry";
import { isSpokenOrForwardedOwnerAsk } from "../../records/ledger-entry";
import type { MainSessionScreen } from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";

/** His screen as entry kept it with his ask (`openEntry` writes it), or nothing; its `title` is the open thing's, never his words. */
export const screenOf = (stored: string | null | undefined) =>
  stored ? { screen: JSON.parse(stored) as MainSessionScreen } : {};

/** Where told ask `ask` was received (its `ask.told` event row, for any agent), or null before. */
export const forwardedAskReceiptOf = (db: AgentService["db"], ask: string) =>
  db
    .query<{ assignment_id: string; rowid: number }, [string, string]>(
      "select assignment_id, rowid from event where name = ? and event_id = ?"
    )
    .get(ASK_TOLD, ask);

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
    : db
        .query<{ entryId: number }, [string, string]>(
          "select entry_id as entryId from handed_work where assignment_id = ? and handed_at = ?"
        )
        .get(String(a.after.to), a.at)?.entryId;

/**
 * His words through Ask Life that the main session told an agent (`forward_owner_ask_to_agent`), as that agent reads them through its
 * agent tool server (`read_forwarded_owner_ask`): only one received on assignment `s` (its `ask.told` event there). Verbatim, as data,
 * with his thread entry they came from (`entry`, for `read_assignment_origin_conversation`) and his screen then (`screen`), when kept.
 */
export function readForwardedOwnerAsk(
  { db }: AgentService,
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
    !(a?.instruction && isSpokenOrForwardedOwnerAsk(a) && toldToOf(a)) ||
    isSuperseded(db, String(a.after.to), a)
  ) {
    throw notDone(`no told ask ${ask} was received here.`);
  }
  const entry = entryOfAsk(db, a);
  if (entry !== undefined && !shownEntryOf(db, entry)) {
    throw notDone(`no told ask ${ask} was received here.`);
  }
  return {
    at: a.instruction.at,
    entry,
    // What was open on his screen as he asked: "it" or "this" in his words may be one of its refs.
    ...screenOf(
      entry === undefined
        ? undefined
        : db
            .query<{ screen: string | null }, [number]>(
              "select screen from thread_entry where id = ?"
            )
            .get(entry)?.screen
    ),
    // The matter the main session handed it on (`forward_owner_ask_to_agent` `matter`).
    matter: typeof a.after.matter === "string" ? a.after.matter : undefined,
    words: a.instruction.quote,
  };
}

// Only the receiving assignment gets the quote. Events and sibling notices stay facts only.
export function forwardedWordsOf(
  service: AgentService,
  s: Pick<AssignmentRow, "id">,
  events: readonly Pick<EventRow, "name" | "payload">[]
) {
  return events.flatMap((e) => {
    if (e.name !== ASK_TOLD) {
      return [];
    }
    const { ask } = JSON.parse(e.payload) as { ask?: string };
    if (typeof ask !== "string") {
      return [];
    }
    try {
      const { entry, words } = readForwardedOwnerAsk(service, s, ask);
      // A Start on held work has no thread entry. The authorized quote still belongs here.
      return [
        asDataOf(
          "read_forwarded_owner_ask",
          JSON.stringify({ ask, entry, words })
        ),
      ];
    } catch (error) {
      if (error instanceof Refused) {
        return [];
      }
      throw error;
    }
  });
}
