import type { Changes, Database, SQLQueryBindings } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { OUTLIVES_LAST_ASSIGNMENT_ROLES } from "../../agent-service-reads/agent-role-policy";
import type { AgentRow } from "../../agent-service-reads/agent-service-read";
import {
  AGENT_SERVICE_RUN,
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
import {
  keptFileOwnerCursorOf,
  readKeptFileOwners,
} from "../../agent-service-reads/ask-files";
import type { HandedRecord } from "../../agent-service-reads/handed-work-reads";
import { handedRecordName } from "../../agent-service-reads/handed-work-reads";
import {
  meaningSinceCursorOf,
  parseMeaningSinceMap,
} from "../../agent-service-reads/meaning-wait-reads";
import { waitScheduleCursorOf } from "../../agent-service-reads/reminder-schedule";
import type { WakeEventName } from "../../agent-service-reads/wake-policy";
import { clock } from "../../core/clock";
import type { Embedder } from "../../core/embedder";
import { parseJsonWith } from "../../core/json";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { openWritable } from "../../core/sqlite";
import type { EventChannel } from "../../events/event-channels";
import type { ListenedSource } from "../../events/events";
import { ASK_TOLD, requestAnswerEventMatchOf } from "../../events/events";
import type { RunningMatter } from "../../memory/needs-owner/matter-list";
import { meaningKeyOf } from "../../memory/observer/meaning-waits";
import type { LedgerEntry } from "../../records/ledger-entry";
import type {
  AgentWait,
  EventFilter,
  QuietLine,
} from "../../records/registered-agent";
import type { LatestMessages } from "../../wire/latest-messages-wire";
import type { ChatPluginReader, Runtime } from "../contracts/contract";

// The agent service's writes to its store (schema: `agent-service-reads/agent-service-schema.ts`), and its one opener: only the store writes it.
// The connection `openAgentServiceStore` hands out is query-only (`pragma query_only`): a write anywhere but inside `writing` throws
// "attempt to write a readonly database", so no caller holds a writable handle.

/** The agent service: its store, the runtimes it drives by name, and the message sources it polls (all that are on, unless a test gives its own). */
export interface AgentService {
  /** The event channels the agent service reads; none given: `EVENT_CHANNELS`. */
  channels?: EventChannel[];
  /** Host-injected reader for the enabled chat plugin and its key (`host/commands/plugin-chat-host.ts`). */
  chatPlugins?: ChatPluginReader;
  /** What works on the owner's computer as a full turn starts (`computer-now.ts`), for its message; none given: nothing said. */
  computerNow?: () => Promise<string | undefined>;
  db: Database;
  /** The wide net's embedder (`close-over-matter-assignments.ts`); none given: voice's (`embedderNow`), null: none. */
  embedder?: Embedder | null;
  /**
   * The embedded T3's runtimes (`T3_RUNTIMES`): one for any instance id, refused from T3's live catalog, and the
   * owner's choices written from it. None given (a test): `runtimes` alone.
   */
  instances?: {
    refreshChoices: () => Promise<unknown>;
    runtime: (instanceId: string) => Runtime;
    tidyThreads: (db: Database) => Promise<void>;
  };
  /** The running matters the main session is told of; none given: the gateway's (`callRunningMatters`). */
  runningMatters?: () => Promise<{ matters: RunningMatter[] }>;
  /** His situation the main session is told of; none given: the gateway's (`callOwnerSituation`). */
  ownerSituation?: () => Promise<{ built: string; text: string }>;
  /** His latest chat messages the main session is told of; none given: the gateway's (`callLatestMessages`). */
  latestMessages?: (
    known?: Readonly<Record<string, string>>
  ) => Promise<LatestMessages>;
  /** Runtimes by instance id that answer before `instances` (a test's fakes). */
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
          log("agent-service.runtime", {
            ...errorOf(error),
            ok: false,
            what: "write",
          })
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
 * Checkpoints WAL and switches the store to rollback-journal mode outside a transaction so no `-wal`/`-shm` side
 * files remain on a staged restore copy, then restores `pragma query_only` to its prior state.
 */
export function checkpointToRollbackJournal(db: Database): void {
  if ((writeDepths.get(db) ?? 0) > 0) {
    throw new Error("cannot switch journal mode inside a store write");
  }
  const wasQueryOnly = db.query("pragma query_only").values()[0]?.[0] === 1;
  if (wasQueryOnly) {
    db.run("pragma query_only = 0");
  }
  try {
    db.run("pragma wal_checkpoint(TRUNCATE)");
    db.run("pragma journal_mode = delete");
  } finally {
    if (wasQueryOnly) {
      db.run("pragma query_only = 1");
    }
  }
}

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
    db
      .query("select 1 from sqlite_master where type = 'table' limit 1")
      .get() !== null
  ) {
    if (isOldShape(db, true) || storeVersionOf(db) !== STORE_VERSION) {
      db.close();
      throw new Error(NOT_MIGRATED);
    }
  } else {
    db.transaction(() => {
      db.run(SCHEMA + HANDOFF_TRIGGERS);
      db.run(`pragma user_version = ${STORE_VERSION}`);
    }).immediate();
  }
  db.run("pragma query_only = 1");
  return db;
}

/** Opens the agent service's store for one call and closes it after, for callers outside the store. */
export const withAgentServiceStore = <T>(fn: (db: Database) => T): T => {
  const db = openAgentServiceStore();
  try {
    return fn(db);
  } finally {
    db.close();
  }
};

export const saveCursor = (db: Database, name: string, value: string | null) =>
  value === null
    ? runWrite(db, "delete from cursor where name = ?", [name])
    : runWrite(
        db,
        "insert into cursor (name, value) values (?, ?) on conflict (name) do update set value = excluded.value",
        [name, value]
      );

/** Records that `agent` (and optional `assignment`) kept private file `id`, so only authorized owners may attach it to a request. */
export function recordKeptFileOwner(
  db: Database,
  id: string,
  owner: { agent: string; assignment?: string }
) {
  const existing = readKeptFileOwners(db, id);
  const already = existing.some(
    (o) => o.agent === owner.agent && o.assignment === owner.assignment
  );
  if (already) {
    return;
  }
  const next = [...existing, { ...owner, at: clock().toISOString() }];
  saveCursor(db, keptFileOwnerCursorOf(id), JSON.stringify({ owners: next }));
}

/**
 * The agent service's cursor over the ledger for his spoken and told asks (`agent-service/main-session/spoken-and-told-ask-intake.ts`): how many lines it has read, and
 * the asks read that still wait for a place (`waiting`), so one that waits never holds the scan.
 */
const SPOKEN_AND_TOLD_ASKS_CURSOR = "spoken-asks"; // the stored key keeps its old name
export interface SpokenAndForwardedOwnerAsksCursor {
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
function giveBack(db: Database, id: string) {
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

/** Keeps each unchanged meaning's `since` unless `at` is earlier, stamps `at` for newly added meanings, and deletes the cursor when none remain. */
export function saveMeaningSince(
  db: Database,
  cursor: string,
  filters: readonly EventFilter[],
  at: Date
): void {
  const meanings = [
    ...new Set(
      filters.flatMap((f) => (f.meaning === undefined ? [] : [f.meaning]))
    ),
  ];
  if (meanings.length === 0) {
    saveCursor(db, cursor, null);
    return;
  }
  const prev = parseMeaningSinceMap(readCursor(db, cursor));
  const iso = at.toISOString();
  const next: Record<string, string> = {};
  for (const m of meanings) {
    const k = meaningKeyOf(m);
    const kept = prev[k];
    next[k] =
      kept !== undefined && Date.parse(kept) <= at.getTime() ? kept : iso;
  }
  if (!Bun.deepEquals(prev, next)) {
    saveCursor(db, cursor, JSON.stringify(next));
  }
}

/** Writes assignment `id`'s wait: one its agent set, or the default one. Keeps each unchanged meaning's `since`. */
export const writeWait = (
  db: Database,
  id: string,
  w: AgentWait,
  isDefault: boolean
) =>
  writing(db, () => {
    const res = runWrite(
      db,
      "update assignment set wait_events = ?, wait_until = ?, wait_reason = ?, wait_is_default = ? where id = ? and closed_at is null",
      [JSON.stringify(w.events), w.until, w.reason, isDefault ? 1 : 0, id]
    );
    if (res.changes > 0) {
      saveMeaningSince(db, meaningSinceCursorOf(id), w.events, clock());
    }
    return res;
  });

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

/** Distinct non-null `matter_id`s currently held by open assignments. */
export const openAssignmentMatterIds = (db: Database): string[] =>
  db
    .query<{ matter_id: string }, []>(
      "select distinct matter_id from assignment where closed_at is null and matter_id is not null"
    )
    .all()
    .map((r) => r.matter_id);

/** Clears a canonical Matter assignment's SQL wait columns so `matter-waits.ts` is its sole wake scheduler. */
export const clearAssignmentWait = (db: Database, id: string) =>
  runWrite(
    db,
    "update assignment set wait_events = '[]', wait_until = null, wait_reason = null, wait_is_default = 0 where id = ? and closed_at is null and matter_id is not null",
    [id]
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
  typeof q.doing === "string" && q.doing !== ""
    ? runWrite(
        db,
        "insert or replace into quiet_line (assignment_id, doing, eta, at, rev) values (?, ?, ?, ?, ?)",
        [id, q.doing, q.eta ?? null, at.toISOString(), crypto.randomUUID()]
      )
    : undefined;

/**
 * Ends agent `agent` (`status`, `outcome`) when it holds no open assignment and no matter it gave away by a move that
 * may still roll back to it (committed, not failed, its new holder's first turn not begun: decision 78): the one ending
 * rule, after a close or a move. Reserved roles outlive their last assignment, and so does a project's owner, unless its
 * first turn never began: it then ends, so the next start makes a new one.
 */
export const endWhenIdle = (
  db: Database,
  agent: string,
  status: "ended" | "handed_over",
  outcome: string | null
) =>
  runWrite(
    db,
    `update agent set status = ?, stopped_at = null, ended_at = ?, outcome = ? where id = ? and (role is null or role not in (${OUTLIVES_LAST_ASSIGNMENT_ROLES.map(() => "?").join(", ")}))
      and (project is null or (
        exists (select 1 from assignment s where s.agent_id = agent.id and s.why_not_started is not null)
        and not exists (select 1 from turn t where t.agent_id = agent.id and t.begun_at is not null)))
      and not exists (select 1 from assignment s where s.agent_id = agent.id and s.closed_at is null)
      and not exists (select 1 from move m join agent_change c on c.ask = m.ask where m.agent_id = agent.id
        and m.assignment_id is not null and m.moved_at is not null and c.error is null and m.failed is null
        and not exists (select 1 from turn t where t.move = m.ask and t.begun_at is not null))`,
    [
      status,
      clock().toISOString(),
      outcome,
      agent,
      ...OUTLIVES_LAST_ASSIGNMENT_ROLES,
    ]
  );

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

/**
 * Closes assignment `id` once (`outcome`, or `whyNotStarted` for one whose first turn never began),
 * gives back the spoken asks it never handed (`giveBack`), and ends its agent when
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
  giveBack(db, id);
  saveCursor(db, meaningSinceCursorOf(id), null);
  saveCursor(db, waitScheduleCursorOf(id), null);
  endWhenIdle(
    db,
    s.agent_id,
    end.replaced ? "handed_over" : "ended",
    end.outcome
  );
  return true;
}

/**
 * Moves open assignment `id` to agent `to`, with its wait, times, events and cards. What the old agent's sessions were shown
 * of it is shown again to the new one (`forgetShownSteps`). The agent it leaves is the caller's to end (`endWhenIdle`).
 * In the caller's transaction. The agent it left, or null when nothing moved.
 */
export function moveAssignment(db: Database, id: string, to: string) {
  const row = db
    .query<{ agent_id: string; matter_id: string | null }, [string]>(
      "select agent_id, matter_id from assignment where id = ? and closed_at is null"
    )
    .get(id);
  const from = row?.agent_id;
  if (typeof from !== "string" || from === "" || from === to) {
    return null;
  }
  runWrite(db, "update assignment set agent_id = ? where id = ?", [to, id]);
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

/** Posts a line for the report (`life agent-service report-line`): one per source per day, a second that day replacing it. */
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
 * Records the fresh session turn `turn` of `a` started (`started`): ends only the prior open session of the same
 * assignment for worker agents (or all open sessions for standing roles like `main`), marks `is_reads` immutably,
 * and points the agent and turn at the new session. A write that fails is logged (its run goes on, watched) and
 * returns false.
 */
export function recordSession(
  { db }: AgentService,
  a: Pick<AgentRow, "id" | "role" | "runtime">,
  turn: number,
  started: { link: string; ref: string; rulesDigest?: string },
  isReads = false
) {
  const at = clock().toISOString();
  try {
    writing(db, () => {
      const assignmentId =
        a.role === null
          ? (db
              .query<{ assignment_id: string }, [number]>(
                "select assignment_id from turn where id = ?"
              )
              .get(turn)?.assignment_id ?? null)
          : null;
      if (assignmentId !== null) {
        db.run(
          `update session set ended_at = ?, why_ended = 'fresh'
           where agent_id = ? and ended_at is null
             and ref in (select distinct session from turn where agent_id = ? and assignment_id = ? and session is not null)`,
          [at, a.id, a.id, assignmentId]
        );
      } else {
        db.run(
          "update session set ended_at = ?, why_ended = 'fresh' where agent_id = ? and ended_at is null",
          [at, a.id]
        );
      }
      db.run(
        "insert into session (agent_id, runtime, ref, link, started_at, rules_digest, is_reads) values (?, ?, ?, ?, ?, ?, ?)",
        [
          a.id,
          a.runtime,
          started.ref,
          started.link,
          at,
          started.rulesDigest ?? null,
          isReads ? 1 : 0,
        ]
      );
      db.run("update agent set session = ?, link = ? where id = ?", [
        started.ref,
        started.link,
        a.id,
      ]);
      db.run("update turn set session = ? where id = ?", [started.ref, turn]);
    });
    return true;
  } catch (error) {
    log("agent-service.runtime", {
      agent: a.id,
      ...errorOf(error),
      ok: false,
      what: "session",
    });
    return false;
  }
}

/**
 * Binds a resumed session to the agent's active pointer and the running turn row so steering, reminders,
 * cancellation and deletion checks target the resumed conversation.
 */
export function bindResumedSession(
  { db }: AgentService,
  a: Pick<AgentRow, "id">,
  turn: number,
  resumed: { link: string; ref: string }
) {
  try {
    writing(db, () => {
      db.run("update agent set session = ?, link = ? where id = ?", [
        resumed.ref,
        resumed.link,
        a.id,
      ]);
      db.run("update turn set session = ? where id = ?", [resumed.ref, turn]);
    });
    return true;
  } catch (error) {
    log("agent-service.runtime", {
      agent: a.id,
      ...errorOf(error),
      ok: false,
      what: "session_resume",
    });
    return false;
  }
}

export const HANDOFF_TRIGGERS = `
  create trigger if not exists finish_project_handoff after update of closed_at on assignment
    when old.closed_at is null and new.closed_at is not null begin
    update handed_work set ended_at = new.closed_at
      where assignment_id = new.id and kind = 'project' and ended_at is null;
  end;
  create trigger if not exists finish_turn_handoff after update of ended_at on turn
    when new.ended_at is not null and new.${AGENT_SERVICE_RUN} begin
    update handed_work set ended_at = new.ended_at
      where assignment_id = new.assignment_id and kind <> 'project' and handed_at <= new.started_at
        and (ended_at is null or ended_at > new.ended_at);
  end;
`;
