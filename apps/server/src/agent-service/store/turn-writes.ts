import type { Database } from "bun:sqlite";

import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import type { SelectedEvent } from "../../agent-service-reads/turn-event-reads";
import {
  eventRefOf,
  handedCountOf,
} from "../../agent-service-reads/turn-event-reads";
import { MATTER_WOKE_EVENT } from "../../agent-service-reads/wake-policy";
import { clock } from "../../core/clock";
import type { TurnOutcome } from "../../records/registered-agent";
import type { PlanStep, Usage } from "../contracts/contract";
import { defaultWaitOf } from "../contracts/wake-rule";
import {
  runWrite,
  withAgentServiceStore,
  writeWait,
} from "./agent-service-writes";

// Store write transitions for `turn`, `turn_input`, `spending_stop_request`, and turn-linked `session` context.
// Store functions never open their own `db.transaction(...)`; callers own transaction boundaries.

/** Inserts a claimed open turn row (its agent active and its assignment open: `claimAgentTurn` checks) and optionally links `thread_entry.turn_id`. Returns the new turn id. */
export function claimTurn(
  db: Database,
  t: {
    agentId: string;
    assignmentId: string;
    cause: string;
    model: string;
    move: string | null;
    session: string | null;
    startedAt: string;
    threadEntryId?: number;
  }
) {
  const id = Number(
    runWrite(
      db,
      "insert into turn (agent_id, assignment_id, session, cause, started_at, model, move, matter_id) values (?, ?, ?, ?, ?, ?, ?, (select matter_id from assignment where id = ?2))",
      [
        t.agentId,
        t.assignmentId,
        t.session,
        t.cause,
        t.startedAt,
        t.model,
        t.move,
      ]
    ).lastInsertRowid
  );
  if (t.threadEntryId !== undefined) {
    runWrite(db, "update thread_entry set turn_id = ? where id = ?", [
      id,
      t.threadEntryId,
    ]);
  }
  return id;
}

/** Deletes an unbegun open turn row along with its `thread_entry` link and `turn_input` rows. True if a row was deleted. */
export function rollbackUnbegunTurn(db: Database, turnId: number) {
  const { changes } = runWrite(
    db,
    "delete from turn where id = ? and begun_at is null and ended_at is null",
    [turnId]
  );
  if (changes === 0) {
    return false;
  }
  runWrite(
    db,
    "update thread_entry set turn_id = null, told = '[]' where turn_id = ?",
    [turnId]
  );
  runWrite(db, "delete from turn_input where turn_id = ?", [turnId]);
  return true;
}

/** Record T3's destination on this claim without changing the agent's default or a settled turn. */
export function recordClaimedModel(
  db: Database,
  turnId: number,
  model: string
) {
  return (
    runWrite(
      db,
      "update turn set model = ? where id = ? and begun_at is null and ended_at is null",
      [model, turnId]
    ).changes === 1
  );
}

/** Stamps `begun_at` on turn `turnId`. */
export const beginTurn = (db: Database, turnId: number, at: string) =>
  runWrite(
    db,
    "update turn set begun_at = ? where id = ? and begun_at is null and ended_at is null",
    [at, turnId]
  );

/** Records `events` still pending on `event` as handed to `turnId` in `turn_input`. */
export function recordTurnInputEvents(
  db: Database,
  turnId: number,
  events: readonly SelectedEvent[],
  handedAt: string,
  appliedAt: string | null
) {
  for (const e of events) {
    runWrite(
      db,
      "insert or ignore into turn_input (turn_id, source, ref, handed_at, applied_at) select ?, 'event', ?, ?, ? where exists (select 1 from event where assignment_id = ? and rowid = ? and event_id = ? and received_at = ? and consumed_at is null and dropped_at is null)",
      [
        turnId,
        `${e.eventId}@${e.receivedAt}`,
        handedAt,
        appliedAt,
        e.assignmentId,
        e.rowid,
        e.eventId,
        e.receivedAt,
      ]
    );
  }
}

/** Records `usage` on turn `turnId` and sets `session.context_at_first_call` once if reported. */
export function recordTurnUsage(
  db: Database,
  turnId: number,
  sessionRef: string | null,
  usage: Usage
) {
  runWrite(
    db,
    "update turn set tokens_in = coalesce(tokens_in, 0) + ?1, tokens_cached = coalesce(tokens_cached, 0) + ?2, tokens_out = coalesce(tokens_out, 0) + ?3, context_used = coalesce(?4, context_used), cost_usd = case when tokens_in is null then ?5 else cost_usd + ?5 end, delegated_usd = case when ?7 is null then delegated_usd else coalesce(delegated_usd, 0) + ?7 end where id = ?6",
    [
      usage.tokensIn,
      usage.tokensCached,
      usage.tokensOut,
      usage.contextLast,
      usage.billedUsd ?? null,
      turnId,
      usage.delegatedUsd ?? null,
    ]
  );
  if (
    typeof usage.contextFirst === "number" &&
    sessionRef !== null &&
    sessionRef !== ""
  ) {
    runWrite(
      db,
      "update session set context_at_first_call = ? where ref = ? and context_at_first_call is null",
      [usage.contextFirst, sessionRef]
    );
  }
}

/** Ends open spend-only turn `turnId` once at `at`: never begun, no outcome, no context. Its usage is recorded even when the turn was already ended (preempted or cut). How many rows it ended (0 or 1). */
export const endSpendOnlyTurn = (
  db: Database,
  turnId: number,
  at: string,
  usage: Usage | undefined
): number => {
  const { changes } = runWrite(
    db,
    "update turn set ended_at = ? where id = ? and ended_at is null",
    [at, turnId]
  );
  if (usage) {
    recordTurnUsage(db, turnId, null, {
      ...usage,
      contextFirst: null,
      contextLast: null,
    });
  }
  return changes;
};

/**
 * Closes open turn `turnId` once: stamps `ended_at` and `outcome`, commits or forgets its shown `step` inputs,
 * records `usage`, settles handed events (`consumed_at` or `dropped_at` at `maxHanded`), and prunes settled
 * `turn_input` event rows. Returns false if the turn was already closed.
 */
export function closeTurn(
  db: Database,
  t: {
    assignmentId: string;
    at: string;
    consumeMatterDeadlines?: boolean;
    maxHanded: number;
    outcome: TurnOutcome;
    refusedBeforeIso: string | null;
    session: string | null;
    turnId: number;
    usage: Usage | undefined;
  }
) {
  const { changes } = runWrite(
    db,
    "update turn set ended_at = ?, outcome = ? where id = ? and ended_at is null",
    [t.at, t.outcome, t.turnId]
  );
  if (changes === 0) {
    return false;
  }
  // A turn that never began read nothing it was handed at its claim: none of it counts as handed.
  runWrite(
    db,
    "delete from turn_input where turn_id = ? and source = 'event' and (select begun_at from turn where id = turn_input.turn_id) is null",
    [t.turnId]
  );
  runWrite(
    db,
    t.outcome === "failed" || t.outcome === "cut"
      ? "delete from turn_input where turn_id = ? and source = 'step'"
      : "update turn_input set applied_at = ?2 where turn_id = ?1 and source = 'step'",
    t.outcome === "failed" || t.outcome === "cut"
      ? [t.turnId]
      : [t.turnId, t.at]
  );
  if (t.usage) {
    recordTurnUsage(db, t.turnId, t.session, t.usage);
  }
  if (t.outcome !== "cut") {
    if (t.consumeMatterDeadlines === true) {
      runWrite(
        db,
        `update event set consumed_at = ?1 where assignment_id = ?2 and consumed_at is null and dropped_at is null and name = ?5 and case when json_valid(payload) and json_type(payload) = 'object' then json_type(payload, '$.why') = 'text' and json_extract(payload, '$.why') = 'until' else 0 end and ${eventRefOf("event")} in (select ref from turn_input where turn_id = ?3 and source = 'event' and applied_at is not null and (?4 is null or applied_at < ?4))`,
        [t.at, t.assignmentId, t.turnId, t.refusedBeforeIso, MATTER_WOKE_EVENT]
      );
    }
    const settles =
      t.outcome === "waited" || t.outcome === "finished"
        ? "consumed_at = ?1 where true"
        : `dropped_at = ?1 where ${handedCountOf("event", true)} >= ${t.maxHanded}`;
    runWrite(
      db,
      `update event set ${settles} and assignment_id = ?2 and consumed_at is null and dropped_at is null and ${eventRefOf("event")} in (select ref from turn_input where turn_id = ?3 and source = 'event' and applied_at is not null and (?4 is null or applied_at < ?4))`,
      [t.at, t.assignmentId, t.turnId, t.refusedBeforeIso]
    );
    // From the assignment's handed refs (only unsettled ones remain), each settled event sought by its id: never a scan
    // of the assignment's settled history. A ref's event id is all before its last `@` (`eventRefOf`).
    runWrite(
      db,
      `delete from turn_input where rowid in (select i.rowid from turn t cross join turn_input i on i.turn_id = t.id and i.source = 'event' cross join event e on e.assignment_id = ?1 and e.event_id = substr(rtrim(i.ref, replace(i.ref, '@', '')), 1, length(rtrim(i.ref, replace(i.ref, '@', ''))) - 1) and i.ref = ${eventRefOf("e")} where t.assignment_id = ?1 and (e.consumed_at is not null or e.dropped_at is not null))`,
      [t.assignmentId]
    );
  }
  return true;
}

/**
 * Consumes a still-matching expired SQL wait on the skipped-nudge path (open assignment only):
 * renews a non-Matter assignment via `writeWait` + `defaultWaitOf` (keeping filters and the required non-null deadline),
 * or clears only `wait_until` on a Matter assignment. Leaves future or changed waits untouched.
 */
export function settleSkippedNudgeWait(
  db: Database,
  assignmentId: string,
  expectedWaitUntil: string | null,
  nowMs = clock().getTime()
): boolean {
  if (expectedWaitUntil === null) {
    return false;
  }
  const current = assignmentOf(db, assignmentId);
  if (
    current === null ||
    current.closed_at !== null ||
    current.wait_until !== expectedWaitUntil
  ) {
    return false;
  }
  const waitMs = Date.parse(current.wait_until);
  if (!(waitMs <= nowMs)) {
    return false;
  }
  if (current.matter_id === null) {
    return (
      writeWait(db, current.id, defaultWaitOf(current, nowMs), true).changes > 0
    );
  }
  return (
    runWrite(
      db,
      "update assignment set wait_until = null where id = ? and closed_at is null and matter_id is not null and wait_until = ?",
      [current.id, current.wait_until]
    ).changes > 0
  );
}

/** Stamps `reminded_at` on open unreminded turn `turnId`. True if updated. */
export const setTurnReminded = (db: Database, turnId: number, at: string) =>
  runWrite(
    db,
    "update turn set reminded_at = ? where id = ? and reminded_at is null and ended_at is null",
    [at, turnId]
  ).changes > 0;

/** Clears `reminded_at` on open turn `turnId` (setting fallback `default_wait` outcome if unset). True if updated. */
export const clearTurnReminded = (db: Database, turnId: number) =>
  runWrite(
    db,
    "update turn set reminded_at = null, outcome = coalesce(outcome, 'default_wait') where id = ? and ended_at is null",
    [turnId]
  ).changes > 0;

/** Records matter `steps` shown to turn `turnId` in `turn_input`. */
export function recordShownStepInputs(
  db: Database,
  turnId: number,
  steps: readonly string[],
  at: string
) {
  for (const step of steps) {
    runWrite(
      db,
      "insert or ignore into turn_input (turn_id, source, ref, handed_at) values (?, 'step', ?, ?)",
      [turnId, step, at]
    );
  }
}

/** Marks all unapplied event inputs of `turnId` as applied at `at`. */
export const markTurnEventInputsApplied = (
  db: Database,
  turnId: number,
  at: string
) =>
  runWrite(
    db,
    "update turn_input set applied_at = ? where turn_id = ? and source = 'event' and applied_at is null",
    [at, turnId]
  );

/** Binds spending-stop approval card `requestId` to assignment `assignmentId` and turn `turnId`. */
export const upsertSpendingStopRequestLink = (
  db: Database,
  d: {
    approveOption: string;
    assignmentId: string;
    askedAt: string;
    requestId: string;
    turnId: number;
  }
) =>
  runWrite(
    db,
    "insert or replace into spending_stop_request (request_id, assignment_id, turn_id, approve_option, asked_at) values (?, ?, ?, ?, ?)",
    [d.requestId, d.assignmentId, d.turnId, d.approveOption, d.askedAt]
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

/** Marks turn `turnId` as stopped for spending in-turn. */
export const markTurnStoppedSpending = (db: Database, turnId: number) =>
  runWrite(db, "update turn set stopped_spending = 1 where id = ?", [turnId]);

/**
 * Keeps agent `agentId`'s open turn's task list (`turn_plan`) as its run last wrote it: how many steps are done, of how
 * many, and the step it runs now. Each turn its own row: a later turn on the same thread starts with none.
 */
export const recordTurnPlan = (
  db: Database,
  agentId: string,
  steps: readonly PlanStep[] | string,
  at: string
) =>
  typeof steps === "string"
    ? // A display subject carries no progress. Never displace a plan, even when its update came first.
      runWrite(
        db,
        "insert or ignore into turn_plan (turn_id, done, total, running, at) select id, 0, 0, ?, ? from turn where agent_id = ? and ended_at is null",
        [steps, at, agentId]
      )
    : runWrite(
        db,
        "insert or replace into turn_plan (turn_id, done, total, running, at) select id, ?, ?, ?, ? from turn where agent_id = ? and ended_at is null",
        [
          steps.filter((s) => s.status === "completed").length,
          steps.length,
          steps.find((s) => s.status === "running")?.text.slice(0, 160) ?? null,
          at,
          agentId,
        ]
      );

/** `recordTurnPlan` on the agent service's own store, opened and closed for this one write. It never waits on a busy
 * store (`busy_timeout = 0`): a plan is optional, and the worker's event stream must not stall behind another writer;
 * a busy store throws at once and the next plan update writes again. */
export const recordTurnPlanInStore = (
  agentId: string,
  steps: readonly PlanStep[] | string
) => {
  withAgentServiceStore((db) => recordTurnPlanAtOnce(db, agentId, steps));
};

/** `recordTurnPlan` on a connection of its own that never waits for a busy store: it throws at once instead. */
export const recordTurnPlanAtOnce = (
  db: Database,
  agentId: string,
  steps: readonly PlanStep[] | string
) => {
  db.run("pragma busy_timeout = 0");
  recordTurnPlan(db, agentId, steps, clock().toISOString());
};
