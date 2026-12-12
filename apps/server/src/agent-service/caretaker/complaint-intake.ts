import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  caretakerReceiptOf,
  complaintReceiptOf,
  complaintsAtWork,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { readLines } from "../../core/file-lines";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { COMPLAINT_RECEIVED, IMPORT_PAUSED } from "../../events/events";
import { pausedImportsNow } from "../../host/integrations/paused-imports";
import { recordComplaints } from "../../memory/ledger/complaint-record";
import { readLedgerAskById } from "../../memory/ledger/ledger-store";
import { parseLedgerEntry, readLedger } from "../../memory/ledger/read-ledger";
import { LEDGER } from "../../memory/store/memory-paths";
import { locate } from "../../memory/units/quote-check";
import { complaintOf, isComplaint } from "../../records/ledger-entry";
import {
  caretakerBriefOf,
  roleAssignmentOf,
  roleStartBlockOf,
} from "../assignments/role-agents";
import type { AgentService } from "../store/agent-service-writes";
import {
  COMPLAINTS_CURSOR,
  queue,
  saveCursor,
} from "../store/agent-service-writes";

// The agent service's intake of his complaints (his words through Ask Life, asks of the agent service in the ledger,
// `host/owner-requests/complaints.ts`), each tick before the hand-out, so a start of its own never takes the caretaker's last place.
// From its own cursor over the ledger's lines (at most `ROWS_PER_TICK` a tick), each complaint is received once for the
// caretaker: queued as an event of its assignment, in one transaction with the cursor. That event row is its receipt
// (`complaintReceiptOf`), looked for across every caretaker it ever had, so a complaint received by one that has since
// finished is never received twice. A caretaker active takes it on its current assignment; none, the agent service registers one
// (his complaint opened it); a stopped caretaker, a full agent service, a runtime that does not answer, or a last caretaker that
// never started with no complaint since (`roleStartBlockOf`), leaves it, and the complaints after it, for a later tick. No
// age limit: a complaint waits for the caretaker however long. Its complaint record row is written first
// (`recordComplaints`, for the pending ones only, which also recovers any a crash left out), so a receipt always has its
// row. An assignment that closes gives back what it never handed (`closeOpenAssignment`): received again here.

const ROWS_PER_TICK = 1000;

/**
 * The caretaker's `said` on assignment `s`: found (`locate`) in the words of a complaint at work there, as he said
 * them, with that complaint's ask; a call with none at work there, or words not his, is refused.
 */
export function complaintWordsIn(
  { db }: AgentService,
  s: Pick<AssignmentRow, "id">,
  said: string
) {
  const asks = complaintsAtWork(db)
    .filter((w) => w.assignment === s.id)
    .map((w) => w.ask);
  const found = locate(
    said,
    asks.map((a) => readLedgerAskById(a)?.instruction?.quote ?? "")
  );
  if (!found) {
    throw new Error(
      "Not done: `said` must be his own words of a complaint you are fixing, verbatim (8 characters at least)."
    );
  }
  return { ask: asks[found.line] ?? "", words: found.verbatim };
}

/** When he last complained: a complaint's ask, anywhere in the ledger (the newest, read from the end). */
const readNewestComplaint = () => readLedger().findLast(isComplaint)?.at ?? "";

/**
 * Receives his new complaints for the caretaker: each once, in ledger order; what it could not, left for a later tick.
 * A complaint record that cannot be written holds them all (their receipts and the cursor), logged, and the tick goes on.
 */
export async function receiveComplaints(agentService: AgentService) {
  const { db } = agentService;
  const from = Number(readCursor(db, COMPLAINTS_CURSOR) ?? 0);
  // Its page's lines only (`readLines`): a tick parses no more of the ledger than it reads.
  const rows = Array.from(
    readLines(LEDGER, from, from + ROWS_PER_TICK),
    parseLedgerEntry
  );
  const pending = rows.flatMap((a, i) =>
    a && isComplaint(a) && !complaintReceiptOf(db, a.id)
      ? [{ a, n: from + i }]
      : []
  );
  try {
    recordComplaints(pending.map((p) => p.a));
  } catch (error) {
    log("desk.complaints", { ...errorOf(error), ok: false });
    return;
  }
  // A runtime is asked only when a caretaker must be registered (a process, never inside the transaction).
  const blocked =
    pending.length > 0
      ? await roleStartBlockOf(agentService, "caretaker", readNewestComplaint)
      : undefined;
  const received = db.transaction(() => {
    const to =
      pending.length > 0
        ? roleAssignmentOf(
            agentService,
            "caretaker",
            caretakerBriefOf(),
            blocked
          )
        : null;
    if (to && "why" in to) {
      saveCursor(db, COMPLAINTS_CURSOR, String(pending[0]?.n ?? from));
      return null;
    }
    queue(
      db,
      COMPLAINT_RECEIVED,
      pending.map(({ a }) => ({
        assignment: to?.assignment ?? "",
        eventId: a.id,
        payload: { ask: a.id },
      }))
    );
    saveCursor(db, COMPLAINTS_CURSOR, String(from + rows.length));
    return (
      to && { asks: pending.map((p) => p.a.id), assignment: to.assignment }
    );
  })();
  if (received) {
    log("desk.complaints", received);
  }
}

/** The event id a paused import's receipt is under: its digest, so the same copy is received once, ever. */
const pausedEventIdOf = (digest: string) => `import-paused:${digest}`;

/**
 * Receives the export copies Life cannot read yet for the caretaker: each once, ever, its event id `import-paused:<digest>`
 * and its payload the source and the shape report alone (facts, never words). Blocked as a complaint is: a stopped
 * caretaker, a full agent service, or a last caretaker that never started leaves it for a later tick.
 */
export async function receivePausedImports(agentService: AgentService) {
  const { db } = agentService;
  const pending = (await pausedImportsNow()).filter(
    (p) => !caretakerReceiptOf(db, IMPORT_PAUSED, pausedEventIdOf(p.digest))
  );
  if (pending.length === 0) {
    return;
  }
  // Anything new since the last caretaker: the newest copy that waits.
  const newest =
    pending
      .map((p) => p.at)
      .sort()
      .at(-1) ?? "";
  const blocked = await roleStartBlockOf(
    agentService,
    "caretaker",
    () => newest
  );
  const received = db.transaction(() => {
    const to = roleAssignmentOf(
      agentService,
      "caretaker",
      caretakerBriefOf(),
      blocked
    );
    if ("why" in to) {
      return null;
    }
    queue(
      db,
      IMPORT_PAUSED,
      pending.map((p) => ({
        assignment: to.assignment,
        eventId: pausedEventIdOf(p.digest),
        payload: { report: p.report, source: p.source },
      }))
    );
    return { assignment: to.assignment, sources: pending.map((p) => p.source) };
  })();
  if (received) {
    log("desk.imports", received);
  }
}

/** Complaint `ask` as its caretaker reads it through its agent tool server (`read_complaint`): only one received on assignment `s`. */
export function readComplaint(
  { db }: AgentService,
  s: Pick<AssignmentRow, "id">,
  ask: string
) {
  if (complaintReceiptOf(db, ask)?.assignment !== s.id) {
    return { error: `Not done: no complaint ${ask} was received here.` };
  }
  const a = readLedgerAskById(ask);
  const c = a && complaintOf(a);
  if (!(a && c)) {
    return { error: `Not done: no complaint ${ask} was received here.` };
  }
  return {
    at: a.at,
    decision: c.decision,
    // An old press's: whether the card Life read was the one he saw.
    ...(c.isAsShown === undefined ? {} : { isAsShown: c.isAsShown }),
    ref: c.ref,
    report: c.report,
    words: a.instruction?.quote ?? "",
  };
}
