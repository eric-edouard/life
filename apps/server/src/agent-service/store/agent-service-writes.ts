import type { Changes, Database, SQLQueryBindings } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentRow } from "../../agent-service-reads/agent-service-read";
import {
  assignmentOf,
  filtersOf,
  handedCountOf,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import {
  isOldShape,
  NOT_MIGRATED,
  STORE_VERSION,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import type { HandedKind } from "../../agent-service-reads/agent-service-turn-reads";
import { HANDED_KINDS } from "../../agent-service-reads/agent-service-turn-reads";
import { requestAssignmentsOf } from "../../agent-service-reads/owner-request-assignment-reads";
import { clock } from "../../core/clock";
import type { Embedder } from "../../core/embedder";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { openWritable } from "../../core/sqlite";
import type { EventChannel } from "../../events/event-channels";
import type { ListenedSource } from "../../events/events";
import {
  ASK_TOLD,
  COMPLAINT_RECEIVED,
  IMPORT_PAUSED,
  requestAnswerEventMatchOf,
} from "../../events/events";
import { readAskPlace } from "../../memory/ledger/read-ledger";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import type { LedgerEntry } from "../../records/ledger-entry";
import type { AgentWait, QuietLine } from "../../records/registered-agent";
import type { Runtime } from "../runtimes/contract";

// The agent service's writes to its store (schema: `agent-service-reads/agent-service-schema.ts`), and its one opener: only the store writes it.
// The connection `openAgentServiceStore` hands out is query-only (`pragma query_only`): a write anywhere but inside `writing` throws
// "attempt to write a readonly database", so no caller holds a writable handle.

/** The agent service: its store, the runtimes it drives by name, and the message sources it polls (all that are on, unless a test gives its own). */
export interface AgentService {
  /** The event channels the agent service reads; none given: `EVENT_CHANNELS`. */
  channels?: EventChannel[];
  db: Database;
  /** The wide net's embedder (`close-over-matter-assignments.ts`); none given: voice's (`embedderNow`), null: none. */
  embedder?: Embedder | null;
  runtimes: Record<string, Runtime>;
  sources?: ListenedSource[];
}

/** Group synchronous store calls atomically without lifting query-only protection between writes. */
export const runAgentServiceTransaction = <T>(db: Database, fn: () => T): T =>
  db.transaction(fn)();

const writeDepths = new WeakMap<Database, number>();

/**
 * Runs `fn`, the store's write, in one transaction with `db`'s query-only flag off (re-entrant: inside another write or
 * a caller's transaction it is a savepoint, the flag off until the outermost ends), then puts the flag back as it was.
 * `fn` must be synchronous: a returned promise throws before the commit, so no other code runs while the flag is off.
 */
export const writing = <T>(db: Database, fn: () => T): T => {
  const depth = writeDepths.get(db) ?? 0;
  const wasQueryOnly =
    depth === 0 && db.query("pragma query_only").values()[0]?.[0] === 1;
  writeDepths.set(db, depth + 1);
  db.run("pragma query_only = 0");
  try {
    return runAgentServiceTransaction(db, () => {
      const out = fn();
      if (out instanceof Promise) {
        out.catch((error: unknown) =>
          log("desk.runtime", { ...errorOf(error), ok: false, what: "write" })
        );
        throw new Error("a store write runs synchronously");
      }
      return out;
    });
  } finally {
    writeDepths.set(db, depth);
    if (wasQueryOnly) {
      db.run("pragma query_only = 1");
    }
  }
};

/** One store statement, written through `writing`. */
export const runWrite = (
  db: Database,
  sql: string,
  ...bindings: SQLQueryBindings[][]
): Changes => writing(db, () => db.run(sql, ...bindings));

/**
 * Opens the agent service's store, query-only (`writing` writes it). A store with no table is made from `SCHEMA` and stamped
 * `STORE_VERSION`; one of an old shape is refused, never migrated here (the helper's store steps run first). Each commit
 * is synced to disk (`synchronous = full`): a card's owner row must survive a crash of the Mac before its card is written.
 */
export function openAgentServiceStore(path = AGENT_SERVICE_STORE) {
  mkdirSync(dirname(path), { recursive: true });
  const db = openWritable(path, 5000, { strict: true });
  db.run("pragma synchronous = full");
  if (
    db.query("select 1 from sqlite_master where type = 'table' limit 1").get()
  ) {
    if (isOldShape(db, true) || storeVersionOf(db) < STORE_VERSION) {
      db.close();
      throw new Error(NOT_MIGRATED);
    }
  } else {
    db.transaction(() => {
      db.run(SCHEMA);
      db.run(`pragma user_version = ${STORE_VERSION}`);
    }).immediate();
  }
  db.run("pragma query_only = 1");
  return db;
}

export const saveCursor = (db: Database, name: string, value: string | null) =>
  value === null
    ? runWrite(db, "delete from cursor where name = ?", [name])
    : runWrite(
        db,
        "insert into cursor (name, value) values (?, ?) on conflict (name) do update set value = excluded.value",
        [name, value]
      );

/** The agent service's cursor over the ledger for his complaints (`agent-service/caretaker/complaint-intake.ts`): how many lines it has read. */
export const COMPLAINTS_CURSOR = "complaints";

/**
 * The agent service's cursor over the ledger for his spoken and told asks (`agent-service/main-session/spoken-and-told-ask-intake.ts`): how many lines it has read, and
 * the asks read that still wait for a place (`waiting`), so one that waits never holds the scan.
 */
const SPOKEN_AND_TOLD_ASKS_CURSOR = "spoken-asks"; // the stored key keeps its old name
export interface SpokenAndForwardedOwnerAsksCursor {
  line: number;
  waiting: string[];
}
export const readSpokenAndForwardedOwnerAsksCursor = (
  db: Database
): SpokenAndForwardedOwnerAsksCursor =>
  JSON.parse(
    readCursor(db, SPOKEN_AND_TOLD_ASKS_CURSOR) ?? '{"line":0,"waiting":[]}'
  );
export const saveSpokenAndForwardedOwnerAsksCursor = (
  db: Database,
  c: SpokenAndForwardedOwnerAsksCursor
) => saveCursor(db, SPOKEN_AND_TOLD_ASKS_CURSOR, JSON.stringify(c));

/**
 * Gives back what assignment `id` received from an intake and never handed to a turn (its agent finished, or its first
 * turn never began, while one came): his complaints, his told asks (`ask.told`) and paused imports. Their receipts (the event rows) go, and each
 * intake takes them again on its next tick, for an agent that will read them: the complaints' cursor steps back to the
 * first of them, the told asks join the asks that wait, a paused import is received again once its receipt is gone.
 * In the caller's transaction.
 */
function giveBack(db: Database, id: string) {
  const back = writing(db, () =>
    db
      .query<
        { event_id: string; name: string },
        [string, string, string, string]
      >(
        `delete from event where assignment_id = ? and name in (?, ?, ?) and ${handedCountOf("event")} = 0 and consumed_at is null and dropped_at is null returning event_id, name`
      )
      .all(id, COMPLAINT_RECEIVED, ASK_TOLD, IMPORT_PAUSED)
  );
  const complaints = back.flatMap((e) =>
    e.name === COMPLAINT_RECEIVED ? (readAskPlace(e.event_id) ?? []) : []
  );
  if (complaints.length > 0) {
    saveCursor(
      db,
      COMPLAINTS_CURSOR,
      String(
        Math.min(Number(readCursor(db, COMPLAINTS_CURSOR) ?? 0), ...complaints)
      )
    );
  }
  const asks = back.flatMap((e) => (e.name === ASK_TOLD ? e.event_id : []));
  if (asks.length > 0) {
    const c = readSpokenAndForwardedOwnerAsksCursor(db);
    saveSpokenAndForwardedOwnerAsksCursor(db, {
      ...c,
      waiting: [...new Set([...c.waiting, ...asks])],
    });
  }
}

/** Writes assignment `id`'s wait: one its agent set, or the default one. */
export const writeWait = (
  db: Database,
  id: string,
  w: AgentWait,
  isDefault: boolean
) =>
  runWrite(
    db,
    "update assignment set wait_events = ?, wait_until = ?, wait_reason = ?, wait_is_default = ? where id = ? and closed_at is null",
    [JSON.stringify(w.events), w.until, w.reason, isDefault ? 1 : 0, id]
  );

/** Marks assignment `id` due now with `reason`, preserving its existing `wait_events` through `writeWait`. */
export function markAssignmentDueNow(db: Database, id: string, reason: string) {
  const s = assignmentOf(db, id);
  if (!s) {
    return;
  }
  writeWait(
    db,
    id,
    { events: filtersOf(s), reason, until: clock().toISOString() },
    false
  );
}

/** Records `assignmentId` as the owner of `decisionId` (`decision_owner`). */
export const recordRequestAssignment = (
  db: Database,
  decisionId: string,
  assignmentId: string
) =>
  runWrite(
    db,
    "insert into decision_owner (decision_id, assignment_id) values (?, ?)",
    [decisionId, assignmentId]
  );

/** Pins a pre-existing or legacy card's owner in `decision_owner` if not already recorded (used by `moveAssignment`). */
const pinRequestAssignment = (
  db: Database,
  decisionId: string,
  assignmentId: string
) =>
  runWrite(
    db,
    "insert or ignore into decision_owner (decision_id, assignment_id) values (?, ?)",
    [decisionId, assignmentId]
  );

/** Marks the agent service turn running on assignment `s`, if any, as heard from now, and how it ends (`outcome`) when given: a turn on another assignment of its agent is never touched. */
export const markTurnHeard = (
  db: Database,
  s: { agent_id: string; id: string },
  outcome?: "waited" | "finished"
) =>
  runWrite(
    db,
    "update turn set heard_at = ?, outcome = coalesce(?, outcome) where agent_id = ? and assignment_id = ? and ended_at is null",
    [clock().toISOString(), outcome ?? null, s.agent_id, s.id]
  );

/**
 * Queues `wakes` (one event each) as `name`, each only once per agent: an event already queued for any assignment of
 * the wake's agent, consumed, dropped or closed, is never queued for another (a poll read again after a restart, or
 * after the assignment it went to closed, wakes no sibling). The one boundary every poll queues through.
 */
export function queue(
  db: AgentService["db"],
  name: string,
  wakes: { assignment: string; eventId: string; payload: unknown }[]
) {
  for (const w of wakes) {
    const { changes } = runWrite(
      db,
      "insert or ignore into event (assignment_id, event_id, name, payload, received_at) select ?1, ?2, ?3, ?4, ?5 where exists (select 1 from assignment where id = ?1 and closed_at is null) and not exists (select 1 from event e join assignment s on s.id = e.assignment_id where e.event_id = ?2 and s.agent_id = (select agent_id from assignment where id = ?1))",
      [
        w.assignment,
        w.eventId,
        name,
        JSON.stringify(w.payload),
        clock().toISOString(),
      ]
    );
    if (changes > 0) {
      log("desk.queued", {
        assignment: w.assignment,
        event: name,
        eventId: w.eventId,
      });
    }
  }
}

/**
 * Deletes unconsumed/undropped `decision.answered` rows of decision `decisionId` other than `keepEventId` (returning affected
 * `assignment_id`s): shared by `stopWithdrawn` and `pollAnswers`.
 */
export function deleteStaleRequestAnswers(
  db: AgentService["db"],
  decisionId: string,
  keepEventId = ""
) {
  const { base, glob } = requestAnswerEventMatchOf(decisionId);
  return writing(db, () =>
    db
      .query<{ assignment_id: string }, [string, string, string]>(
        "delete from event where (event_id = ?1 or event_id glob ?2) and event_id <> ?3 and consumed_at is null and dropped_at is null returning assignment_id"
      )
      .all(base, glob, keepEventId)
  );
}

const quietLineTurns = new WeakMap<Database, Map<string, Promise<void>>>();

/** Serializes `set_assignment_wake_conditions` and `replace_matter_work_notes` per assignment in submission order across concurrent agent tool server calls. */
export async function inQuietLineOrder<T>(
  db: Database,
  assignmentId: string,
  run: () => T | Promise<T>
): Promise<T> {
  let byAssignment = quietLineTurns.get(db);
  if (!byAssignment) {
    byAssignment = new Map();
    quietLineTurns.set(db, byAssignment);
  }
  const prev = byAssignment.get(assignmentId) ?? Promise.resolve();
  const { promise: next, resolve: release } = Promise.withResolvers<void>();
  byAssignment.set(assignmentId, next);
  await prev;
  try {
    return await run();
  } finally {
    release();
    if (byAssignment.get(assignmentId) === next) {
      byAssignment.delete(assignmentId);
    }
  }
}

/** Writes assignment `id`'s quiet line when its agent gave `doing` (its `eta` with it, none: no eta), under a fresh `rev` (what a deletion names); nothing given keeps the last. */
export const writeQuietLine = (
  db: Database,
  id: string,
  q: QuietLine,
  at: Date
) =>
  q.doing &&
  runWrite(
    db,
    "insert or replace into quiet_line (assignment_id, doing, eta, at, rev) values (?, ?, ?, ?, ?)",
    [id, q.doing, q.eta ?? null, at.toISOString(), crypto.randomUUID()]
  );

/**
 * Ends agent `agent` (`status`, `outcome`) when it holds no open assignment and no matter it gave away by a move that
 * may still roll back to it (committed, not failed, its new holder's first turn not begun: decision 78): the one ending
 * rule, after a close or a move.
 */
export const endWhenIdle = (
  db: Database,
  agent: string,
  status: "ended" | "handed_over",
  outcome: string | null
) =>
  runWrite(
    db,
    `update agent set status = ?, stopped_at = null, ended_at = ?, outcome = ? where id = ?
      and not exists (select 1 from assignment s where s.agent_id = agent.id and s.closed_at is null)
      and not exists (select 1 from move m join agent_change c on c.ask = m.ask where m.agent_id = agent.id
        and m.assignment_id is not null and m.moved_at is not null and c.error is null and m.failed is null
        and not exists (select 1 from turn t where t.move = m.ask and t.begun_at is not null))`,
    [status, clock().toISOString(), outcome, agent]
  );

/** Work handed on from his thread entry `entry` to assignment `assignment` (`handed_work`), its `kind`, at `at`: once per entry and assignment. The one writer of `handed_work`. */
export const recordHandedWork = (
  db: Database,
  entry: number,
  assignment: string,
  kind: HandedKind,
  at: string
) =>
  runWrite(
    db,
    "insert or ignore into handed_work (entry_id, assignment_id, kind, handed_at) values (?, ?, ?, ?)",
    [entry, assignment, kind, at]
  );

/**
 * The work told ask `a` handed on (`forward_owner_ask_to_agent`: his thread entry and its kind, `after.entry` and `after.kind`, kept with
 * the ask): written by `tellAgent` at once and again by the intake when it queues the ask, so a crash between the ledger
 * and the store loses nothing. An ask from before they were kept writes nothing.
 */
export function recordToldWork(db: Database, a: LedgerEntry) {
  const { entry, kind, to } = a.after;
  if (typeof entry === "number" && typeof to === "string") {
    const k = HANDED_KINDS.find((x) => x === kind) ?? "other";
    recordHandedWork(db, entry, to, k, a.at);
  }
}

/** Binds `matterId` to `agentId` in `matter_work`, preserving `last_result`/`last_turn_at` across updates. */
export const upsertMatterWork = (
  db: Database,
  w: {
    agentId: string;
    lease?: "idle" | "parked" | "running";
    matterId: string;
    session?: string | null;
  }
) =>
  runWrite(
    db,
    `insert into matter_work (matter_id, agent_id, session, lease)
      values (?, ?, ?, ?)
      on conflict (matter_id) do update set
        agent_id = excluded.agent_id,
        session = coalesce(excluded.session, matter_work.session),
        lease = excluded.lease`,
    [w.matterId, w.agentId, w.session ?? null, w.lease ?? "idle"]
  );

/** Updates the lease (and optionally session) of `matterId` in `matter_work`. */
export const setMatterWorkLease = (
  db: Database,
  matterId: string,
  lease: "idle" | "parked" | "running",
  session?: string | null
) =>
  runWrite(
    db,
    "update matter_work set lease = ?, session = coalesce(?, session) where matter_id = ?",
    [lease, session ?? null, matterId]
  );

/** Records a completed turn's outcome and instant on `matterId` in `matter_work`. */
export const recordMatterWorkTurn = (
  db: Database,
  matterId: string,
  t: {
    lastResult: string | null;
    lastTurnAt: string;
    lease: "idle" | "parked";
    session?: string | null;
  }
) =>
  runWrite(
    db,
    "update matter_work set lease = ?, last_result = ?, last_turn_at = ?, session = coalesce(?, session) where matter_id = ?",
    [t.lease, t.lastResult, t.lastTurnAt, t.session ?? null, matterId]
  );

/** Releases `matterId`'s active lease from `matter_work` (when closed); optionally scoped to `agentId`. */
export const releaseMatterWork = (
  db: Database,
  matterId: string,
  agentId?: string
) =>
  agentId
    ? runWrite(
        db,
        "delete from matter_work where matter_id = ? and agent_id = ?",
        [matterId, agentId]
      )
    : runWrite(db, "delete from matter_work where matter_id = ?", [matterId]);

/** Parks every `matter_work` lease held by `agentId` when that agent stops. */
export const parkAgentMatterWork = (db: Database, agentId: string) =>
  runWrite(db, "update matter_work set lease = 'parked' where agent_id = ?", [
    agentId,
  ]);

/** Resumes every parked `matter_work` lease held by `agentId` when that agent resumes. */
export const unparkAgentMatterWork = (db: Database, agentId: string) =>
  runWrite(
    db,
    "update matter_work set lease = 'idle' where agent_id = ? and lease = 'parked'",
    [agentId]
  );

/**
 * Closes assignment `id` once (`outcome`, or `whyNotStarted` for one whose first turn never began), releases its
 * `matter_work` lease, gives back the complaints and spoken asks it never handed (`giveBack`), and ends its agent when
 * it holds no open assignment after: the one way anything closes, in the caller's transaction. Its agent must be
 * active, or, for a stopped agent he replaced by a new start (`replaced`), stopped: it then ends `handed_over`.
 * Whether it closed.
 */
export function closeOpenAssignment(
  db: Database,
  id: string,
  end: { outcome: string | null; replaced?: true; whyNotStarted?: string }
) {
  const s = db
    .query<{ agent_id: string; matter_id: string | null }, [string, string]>(
      "select agent_id, matter_id from assignment where id = ? and closed_at is null and (select status from agent where agent.id = assignment.agent_id) = ?"
    )
    .get(id, end.replaced ? "stopped" : "active");
  if (!s) {
    return false;
  }
  runWrite(
    db,
    "update assignment set closed_at = ?, outcome = ?, why_not_started = ? where id = ?",
    [clock().toISOString(), end.outcome, end.whyNotStarted ?? null, id]
  );
  if (s.matter_id) {
    releaseMatterWork(db, s.matter_id, s.agent_id);
  }
  giveBack(db, id);
  endWhenIdle(
    db,
    s.agent_id,
    end.replaced ? "handed_over" : "ended",
    end.outcome
  );
  return true;
}

/**
 * Moves open assignment `id` to agent `to`, rebinding `matter_work`, with its wait, times, events, notes file and cards: both agents'
 * cards asked before the agent service kept owners are pinned to their owners first (`assignmentOfOwnerRequest` over `decisions`), since
 * a move changes which assignment is either agent's first. What the old agent's sessions were shown of it is shown
 * again to the new one (`forgetShownSteps`). The agent it leaves is the caller's to end (`endWhenIdle`). In the caller's
 * transaction. The agent it left, or null when nothing moved.
 */
export function moveAssignment(
  db: Database,
  id: string,
  to: string,
  decisions: readonly Pick<SubmittedRequestForOwner, "agent" | "id">[]
) {
  const row = db
    .query<{ agent_id: string; matter_id: string | null }, [string]>(
      "select agent_id, matter_id from assignment where id = ? and closed_at is null"
    )
    .get(id);
  const from = row?.agent_id;
  if (!from || from === to) {
    return null;
  }
  const candidates = decisions.filter(
    (d) => d.agent === from || d.agent === to
  );
  const owners = requestAssignmentsOf(db, candidates);
  for (const d of candidates) {
    const owner = owners.get(d.id);
    if (owner) {
      pinRequestAssignment(db, d.id, owner);
    }
  }
  runWrite(db, "update assignment set agent_id = ? where id = ?", [to, id]);
  if (row.matter_id) {
    const toSession =
      db
        .query<{ session: string | null }, [string]>(
          "select session from agent where id = ?"
        )
        .get(to)?.session ?? null;
    upsertMatterWork(db, {
      agentId: to,
      lease: "idle",
      matterId: row.matter_id,
      session: toSession,
    });
  }
  forgetShownSteps(db, id);
  return from;
}

/** Forgets the matter steps assignment `id`'s turns were shown (`turn_input`): its next turn is shown them again. */
export const forgetShownSteps = (db: Database, id: string) =>
  runWrite(
    db,
    "delete from turn_input where source = 'step' and turn_id in (select id from turn where assignment_id = ?)",
    [id]
  );

/** Posts a line for the report (`life desk report-line`): one per source per day, a second that day replacing it. */
export const postReportLine = (
  db: Database,
  r: { day: string; line: string; link?: string; source: string }
) =>
  runWrite(
    db,
    "insert into report_line (source, day, line, link, posted_at) values (?, ?, ?, ?, ?) on conflict (source, day) do update set line = excluded.line, link = excluded.link, posted_at = excluded.posted_at",
    [r.source, r.day, r.line, r.link ?? null, clock().toISOString()]
  );

/**
 * Records the fresh session turn `turn` of `a` started (`started`): the one before it ended as `fresh`, the agent and the
 * turn pointed at it. A write that fails is logged (its run goes on, watched) and returns false.
 */
export function recordSession(
  { db }: AgentService,
  a: Pick<AgentRow, "id" | "runtime">,
  turn: number,
  started: { link: string; ref: string }
) {
  const at = clock().toISOString();
  try {
    writing(db, () => {
      db.run(
        "update session set ended_at = ?, why_ended = 'fresh' where agent_id = ? and ended_at is null",
        [at, a.id]
      );
      db.run(
        "insert into session (agent_id, runtime, ref, link, started_at) values (?, ?, ?, ?, ?)",
        [a.id, a.runtime, started.ref, started.link, at]
      );
      db.run("update agent set session = ?, link = ? where id = ?", [
        started.ref,
        started.link,
        a.id,
      ]);
      db.run("update turn set session = ? where id = ?", [started.ref, turn]);
      db.run("update matter_work set session = ? where agent_id = ?", [
        started.ref,
        a.id,
      ]);
    });
    return true;
  } catch (error) {
    log("desk.runtime", {
      agent: a.id,
      ...errorOf(error),
      ok: false,
      what: "session",
    });
    return false;
  }
}
