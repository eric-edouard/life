import type { Database } from "bun:sqlite";

import { OUTLIVES_LAST_ASSIGNMENT_ROLES } from "../../agent-service-reads/agent-role-policy";
import {
  assignmentOf,
  filtersOf,
} from "../../agent-service-reads/agent-service-read";
import { meaningSinceCursorOf } from "../../agent-service-reads/meaning-wait-reads";
import { waitScheduleCursorOf } from "../../agent-service-reads/reminder-schedule";
import { clock } from "../../core/clock";
import type { QuietLine } from "../../records/registered-agent";
import { giveBackUnclaimedToldAsks } from "./agent-event-writes";
import { runWrite, saveCursor, writeWait } from "./agent-service-writes";

// Store write transitions for assignment lifecycle (close, move, idle agent ending), wait updates,
// shown-step invalidation, and serialized quiet-line writes.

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
 * Closes assignment `id` once (`outcome`, or `whyNotStarted` for one whose first turn never began),
 * gives back the spoken asks it never handed (`giveBackUnclaimedToldAsks`), and ends its agent when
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
  giveBackUnclaimedToldAsks(db, id);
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

/** Forgets the matter steps assignment `id`'s turns were shown (`turn_input`): its next turn is shown them again. */
export const forgetShownSteps = (db: Database, id: string) =>
  runWrite(
    db,
    "delete from turn_input where source = 'step' and turn_id in (select id from turn where assignment_id = ?)",
    [id]
  );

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
