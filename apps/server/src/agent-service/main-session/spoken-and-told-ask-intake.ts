import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  assignmentOf,
  currentAssignmentOf,
} from "../../agent-service-reads/agent-service-read";
import { clock, HOUR } from "../../core/clock";
import { readLines } from "../../core/file-lines";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pushIdOf } from "../../core/push-id";
import { notDone } from "../../core/refused";
import { ASK_TOLD } from "../../events/events";
import { readLedgerAskById } from "../../memory/ledger/ledger-store";
import { parseLedgerEntry } from "../../memory/ledger/read-ledger";
import { LEDGER } from "../../memory/store/memory-paths";
import type { LedgerEntry } from "../../records/ledger-entry";
import { isSpokenOrForwardedOwnerAsk } from "../../records/ledger-entry";
import { notifyPhone } from "../../sources/voice-server/voice-server-push";
import {
  workerAssignmentOf,
  workerStartBlockOf,
} from "../assignments/role-agents";
import type { AgentService } from "../store/agent-service-writes";
import {
  queue,
  readSpokenAndForwardedOwnerAsksCursor,
  recordToldWork,
  saveSpokenAndForwardedOwnerAsksCursor,
} from "../store/agent-service-writes";
import { askMainSession, isAsking } from "./main-session";
import {
  askEntryOf,
  endEntryWith,
  openEntry,
  screenOf,
} from "./thread-entries";

// The agent service's one intake of his asks of the agent service in the ledger, of two kinds (`isSpokenOrForwardedOwnerAsk` takes both), each tick after
// his complaints: his spoken asks ("hey Life", `host/watcher/hear.ts`) and the told asks (below). Its stored cursor keeps
// its old name, `spoken-asks`. Every spoken ask is one ask of the main session, as his words through Ask Life are (his decision of 27 Nov
// 2026: "The main session"; it hands work on with `forward_owner_ask_to_agent`), and always ends with something he sees (his "Yes,
// always reply" of that day): its thread entry, opened with one push that Life heard him, then its
// answer or its error (`askMainSession`). Its receipt is that entry (`ask_key`: the ask's id), so an ask is asked once;
// it waits in the cursor until its entry is answered. One cut by a restart (its turn begun, held by no process) ends
// with a line saying so, never asked again (`storedAnswerOf`): its acts would run twice. His words the main session handed to one agent
// (`after.to`, `forward_owner_ask_to_agent`) go to that assignment, else its agent's open one, else (its agent ended) to the default
// worker's, registered on the worker brief when none is active (`workerAssignmentOf`); these are the told asks, their receipt their `ask.told` event row, looked for across every agent. An assignment
// that closes gives back what it never handed (`giveBack`). From its own cursor, at most `ROWS_PER_TICK` new lines a
// tick, plus the asks that wait; never dropped, no age limit.

const ROWS_PER_TICK = 1000;

/** Where told ask `ask` was received (its `ask.told` event row, for any agent), or null before. */
const receiptOf = (db: AgentService["db"], ask: string) =>
  db
    .query<{ assignment_id: string }, [string, string]>(
      "select assignment_id from event where name = ? and event_id = ?"
    )
    .get(ASK_TOLD, ask);

/** His words the main session handed to one agent (`after.to`, an assignment); else a spoken ask. */
const toldToOf = (a: LedgerEntry) =>
  typeof a.after.to === "string" ? a.after.to : undefined;

/**
 * Where his words told to assignment `to` go: there while it is open, else its agent's open assignment now; null when
 * there is none (its agent ended: they go to the default worker, `workerAssignmentOf`).
 */
function toldPlaceOf(db: AgentService["db"], to: string) {
  const s = assignmentOf(db, to);
  if (!s || s.closed_at === null) {
    return s?.id ?? null;
  }
  const now = currentAssignmentOf(db, s.agent_id);
  return now?.closed_at === null ? now.id : null;
}

/** A told ask's `ask.told` facts: where his words are and the assignment they were told to, never the words. */
const payloadOf = (a: LedgerEntry, to: string) => ({
  ask: a.id,
  at: a.instruction?.at,
  by: { to, why: "told" as const },
});

/** Whether ask `a` needs nothing more here: told and received, or spoken and its entry answered or deleted. */
function isSettled(db: AgentService["db"], a: LedgerEntry) {
  if (toldToOf(a)) {
    return Boolean(receiptOf(db, a.id));
  }
  const e = askEntryOf(db, a.id);
  return Boolean(e && (e.answered_at || e.deleted_at));
}

/** Where spoken ask `a` was said, when the hearing recorded it: its conversation and the turn it starts at. */
const spokenOf = (a: LedgerEntry) => {
  const { conversation, turns } = a.after;
  const turn = Array.isArray(turns) ? turns[0] : undefined;
  return typeof conversation === "string" && typeof turn === "number"
    ? { conversation, turn }
    : {};
};

/** What he sees on a spoken ask older than `SPOKEN_ASK_FRESH`: never run late, never twice. */
export const TOO_OLD =
  "This was from earlier: say it again if you still want it.";
/** How old a spoken ask may be, from when he said it, and still start a turn. */
export const SPOKEN_ASK_FRESH = HOUR;

/** What he sees on words heard with low confidence (a misheard wake, or another voice): no turn runs on them. */
export const NOT_SURE =
  "Life wasn't sure you were talking to it: say it again.";

/**
 * Spoken ask `a`, asked of the main session unless this process waits on it: one push that Life heard him, which its
 * outcome replaces (the same `pushId`, a kind of `apps/push-relay/push.ts`; never a word of his or Life's through Apple). Words
 * heard with low confidence run no turn; one a restart cut ends in `askMainSession` (`storedAnswerOf`). Each ends with
 * a line.
 */
function askSpoken(agentService: AgentService, a: LedgerEntry) {
  const { db } = agentService;
  if (isAsking(agentService, a.id)) {
    return;
  }
  const outcome =
    (kind: "thread.answered" | "thread.failed" | "thread.heard") => () =>
      notifyPhone({
        kind,
        pushId: pushIdOf(`thread:${askEntryOf(db, a.id)?.id}`),
      });
  const before = askEntryOf(db, a.id);
  const said = Date.parse(a.instruction?.at ?? a.at);
  const why =
    (!(clock().getTime() - said < SPOKEN_ASK_FRESH) && TOO_OLD) ||
    (a.after.confidence === "low" && NOT_SURE);
  if (why) {
    endEntryWith(
      db,
      before?.id ?? openEntry(db, { key: a.id, words: a.instruction?.quote }),
      why,
      true
    );
    outcome("thread.failed")();
    return;
  }
  // Not waited for: a turn of minutes never holds the tick.
  const answered = askMainSession(
    agentService,
    {
      key: a.id,
      spoken: spokenOf(a),
      words: a.instruction?.quote ?? "",
    },
    () => undefined
  );
  const heard = before ? Promise.resolve(true) : outcome("thread.heard")();
  // The outcome after the heard push, so his phone ends on it.
  Promise.all([answered, heard])
    .then(([x]) =>
      outcome(x.kind === "error" ? "thread.failed" : "thread.answered")()
    )
    .catch((error: unknown) =>
      log("desk.asks", { ...errorOf(error), ok: false, what: "main" })
    );
}

/** Receives his new asks of the agent service, each once: a spoken one asked of the main session, a told one queued for its agent. */
export async function receiveSpokenAndForwardedOwnerAsks(
  agentService: AgentService
) {
  const { db } = agentService;
  const cursor = readSpokenAndForwardedOwnerAsksCursor(db);
  // Its page's lines only (`readLines`): a tick parses no more of the ledger than it reads.
  const rows = Array.from(
    readLines(LEDGER, cursor.line, cursor.line + ROWS_PER_TICK),
    parseLedgerEntry
  );
  const all = [
    ...cursor.waiting.flatMap((id) => readLedgerAskById(id) ?? []),
    ...rows.flatMap((a) => (a && isSpokenOrForwardedOwnerAsk(a) ? [a] : [])),
  ].filter((a) => !isSettled(db, a));
  for (const a of all) {
    if (!toldToOf(a)) {
      askSpoken(agentService, a);
    }
  }
  const told = all.flatMap((a) => {
    const to = toldToOf(a);
    return to ? [{ a, place: toldPlaceOf(db, to), to }] : [];
  });
  db.transaction(() => {
    for (const { a } of told) {
      recordToldWork(db, a);
    }
    queue(
      db,
      ASK_TOLD,
      told.flatMap(({ a, place, to }) =>
        place
          ? [{ assignment: place, eventId: a.id, payload: payloadOf(a, to) }]
          : []
      )
    );
  })();
  const orphans = told.filter(({ place }) => !place);
  if (orphans.length > 0) {
    const newest = orphans.reduce((n, { a }) => (a.at > n ? a.at : n), "");
    const blocked = await workerStartBlockOf(agentService, () => newest);
    try {
      db.transaction(() => {
        const place = workerAssignmentOf(agentService, blocked);
        if ("assignment" in place) {
          queue(
            db,
            ASK_TOLD,
            orphans.flatMap(({ a, to }) =>
              receiptOf(db, a.id)
                ? []
                : [
                    {
                      assignment: place.assignment,
                      eventId: a.id,
                      payload: payloadOf(a, to),
                    },
                  ]
            )
          );
        }
      })();
    } catch (error) {
      // Registering the worker failed: its asks wait for the next tick.
      log("desk.asks", { ...errorOf(error), ok: false });
    }
  }
  // The cursor as it stands now (an assignment that closed meanwhile gave asks back into it), in one transaction.
  const waiting = db.transaction(() => {
    const ids = [
      ...new Set([
        ...readSpokenAndForwardedOwnerAsksCursor(db).waiting,
        ...all.map((a) => a.id),
      ]),
    ].filter((id) => {
      const a = readLedgerAskById(id);
      return a ? !isSettled(db, a) : false;
    });
    saveSpokenAndForwardedOwnerAsksCursor(db, {
      line: cursor.line + rows.length,
      waiting: ids,
    });
    return ids;
  })();
  if (all.length > 0) {
    log("desk.asks", { received: all.length - waiting.length, waiting });
  }
}

/**
 * His thread entry told ask `a` came from: `after.entry`, else, for an ask told before it was kept (28 Nov 2026), the
 * work `tellAgent` handed at the ask's own instant. ponytail: drop the second once no such ask stays open (from 2027).
 */
const entryOfAsk = (db: AgentService["db"], a: LedgerEntry) =>
  typeof a.after.entry === "number"
    ? a.after.entry
    : db
        .query<{ entry_id: number }, [string, string]>(
          "select entry_id from handed_work where assignment_id = ? and handed_at = ?"
        )
        .get(String(a.after.to), a.at)?.entry_id;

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
  if (receiptOf(db, ask)?.assignment_id !== s.id) {
    throw notDone(`no told ask ${ask} was received here.`);
  }
  const a = readLedgerAskById(ask);
  if (!(a?.instruction && isSpokenOrForwardedOwnerAsk(a) && toldToOf(a))) {
    throw notDone(`no told ask ${ask} was received here.`);
  }
  const entry = entryOfAsk(db, a);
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
    words: a.instruction.quote,
  };
}
