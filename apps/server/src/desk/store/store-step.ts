import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { DESK_STORE, LIFE_STATE_DIR } from "../../core/paths";
import { isAppState } from "../../core/platform";
import { backUpDb, openWritable } from "../../core/sqlite";
import { eventRefOf } from "../../desk-store/desk-read";
import {
  isBeforeAskTold,
  isBeforeDeskAnchors,
} from "../../desk-store/desk-shape";
import { projectMatterLog } from "../../memory/matters/matter-events";
import { closeAssignmentRow, endWhenIdle } from "./desk-writes";

// The desk's store steps (.claude/rules/memory.md, "A rename or a new field backfills"): only the desk helper runs them,
// at its start, in order; `openDesk` never migrates. A new step is appended to `STORE_STEPS`, nothing else: its new
// columns in `SCHEMA` make an older store old-shape (`desk-store/desk-shape.ts`) until it runs. Delete it once it has run
// on his store; a later change to the store takes in, unchanged, any step not known to have run there.

/** One change to the store's shape: whether a store still needs it, and the change, run in one transaction. */
export interface StoreStep {
  change: (db: Database) => void;
  id: string;
  isBefore: (db: Database) => boolean;
}

/** Each step ref (the book's: its first record, else its id), log step id and matter id in the matter log, to the matter holding it, a merged one followed to the one it went into; the first matter in the log wins a ref two share. */
function matterOfRefs(file?: string) {
  const { matters } = projectMatterLog(undefined, undefined, file);
  const intoOf = new Map(matters.map((m) => [m.id, m.mergedInto]));
  const finalOf = (id: string, hops = 0): string => {
    const into = intoOf.get(id);
    return into && hops < matters.length ? finalOf(into, hops + 1) : id;
  };
  const byRef = new Map<string, string>();
  for (const m of matters) {
    for (const ref of [
      m.id,
      ...m.steps.flatMap((s) => [s.refs[0]?.ref ?? s.id, s.id]),
    ]) {
      if (!byRef.has(ref)) {
        byRef.set(ref, finalOf(m.id));
      }
    }
  }
  return byRef;
}

/** Why an assignment held only by steps no matter holds is closed by the desk-anchors step. */
export const UNMAPPED_OUTCOME = "its steps map to no matter";

/** Binds each assignment a matter held only by its steps' anchors to the matter its first mapped anchor names (#2443). */
function bindMappedAnchors(db: Database, matterLog?: string) {
  const matterOf = matterOfRefs(matterLog);
  const anchors = db
    .query<{ assignment_id: string; step: string }, []>(
      "select n.assignment_id, n.step from anchor n join assignment s on s.id = n.assignment_id where s.matter_id is null and not exists (select 1 from anchor i where i.assignment_id = n.assignment_id and i.step like 'ins\\_%' escape '\\') order by n.rowid"
    )
    .all();
  const bound = new Map<string, string>();
  for (const { assignment_id, step } of anchors) {
    const matter = matterOf.get(step);
    if (matter && !bound.has(assignment_id)) {
      bound.set(assignment_id, matter);
    }
  }
  for (const [assignment, matter] of bound) {
    db.run("update assignment set matter_id = ? where id = ?", [
      matter,
      assignment,
    ]);
    db.run("delete from anchor where assignment_id = ?", [assignment]);
    db.run(
      "insert or ignore into matter_work (matter_id, agent_id, session, lease) select s.matter_id, s.agent_id, a.session, iif(a.status = 'stopped', 'parked', 'idle') from assignment s join agent a on a.id = s.agent_id where s.id = ? and s.closed_at is null and a.status in ('active', 'stopped')",
      [assignment]
    );
  }
}

/**
 * Closes each open assignment still held only by steps no matter holds (no `matter_id`, no intention): its open turn cut
 * first, so nothing resumes it; an active agent's through `closeAssignmentRow` (it gives back, and ends the agent when
 * idle), any other's closed as is, a stopped agent then ended when it holds no open assignment (`endWhenIdle`).
 */
function closeUnmapped(db: Database) {
  const at = clock().toISOString();
  for (const { agent_id, id } of db
    .query<{ agent_id: string; id: string }, []>(
      "select s.id, s.agent_id from assignment s where s.closed_at is null and s.matter_id is null and exists (select 1 from anchor n where n.assignment_id = s.id) and not exists (select 1 from anchor i where i.assignment_id = s.id and i.step like 'ins\\_%' escape '\\')"
    )
    .all()) {
    db.run(
      "update turn set ended_at = ?, outcome = 'cut' where assignment_id = ? and ended_at is null",
      [at, id]
    );
    if (!closeAssignmentRow(db, id, { outcome: UNMAPPED_OUTCOME })) {
      db.run(
        "update assignment set closed_at = ?, outcome = ? where id = ? and closed_at is null",
        [at, UNMAPPED_OUTCOME, id]
      );
      if (
        db
          .query("select 1 from agent where id = ? and status = 'stopped'")
          .get(agent_id)
      ) {
        endWhenIdle(db, agent_id, "ended", UNMAPPED_OUTCOME);
      }
    }
  }
}

/**
 * The desk-anchors step (#2655, #2707, #2385, #2425; his yes of 9 Dec 2026), with the runtime-profiles change it took in
 * (#2443, his OK of 8 Dec 2026): each assignment a matter held only by its steps' anchors takes that matter
 * (`bindMappedAnchors`); one whose steps map to no matter is closed (`closeUnmapped`); every anchor but an intention's
 * goes. The retired `personal` role becomes none; `agent.project`, its index, the empty `project_handoff` table, the
 * unread `answerer_event` table and the unused `assignment.plan_done`, `plan_total` and `plan_now` go. A thread entry gains `told`. The turn-input rows of settled events go.
 */
export const deskAnchorsStep = (matterLog?: string): StoreStep => ({
  change: (db) => {
    bindMappedAnchors(db, matterLog);
    closeUnmapped(db);
    db.run("delete from anchor where step not like 'ins\\_%' escape '\\'");
    db.run("update agent set role = null where role = 'personal'");
    db.run("drop index if exists agent_by_project");
    if (
      db
        .query(
          "select 1 from pragma_table_info('agent') where name = 'project'"
        )
        .get()
    ) {
      db.run("alter table agent drop column project");
    }
    for (const column of ["plan_done", "plan_total", "plan_now"]) {
      if (
        db
          .query("select 1 from pragma_table_info('assignment') where name = ?")
          .get(column)
      ) {
        db.run(`alter table assignment drop column ${column}`);
      }
    }
    db.run("drop table if exists project_handoff");
    db.run("drop table if exists answerer_event");
    if (
      !db
        .query(
          "select 1 from pragma_table_info('thread_entry') where name = 'told'"
        )
        .get()
    ) {
      db.run(
        "alter table thread_entry add column told text not null default '[]'"
      );
    }
    db.run(
      `delete from turn_input where source = 'event' and exists (select 1 from turn t join event e on e.assignment_id = t.assignment_id where t.id = turn_input.turn_id and ${eventRefOf("e")} = turn_input.ref and (e.consumed_at is not null or e.dropped_at is not null))`
    );
  },
  id: "2026-12-09-desk-anchors",
  isBefore: isBeforeDeskAnchors,
});

/**
 * The ask-told step (#1511, his yes of 9 Dec 2026 on the rename): his words the main session told an agent are the event
 * `ask.told`, once `ask.spoken`, a name it shared with his spoken asks. The name is stored only in `event.name`.
 */
export const askToldStep: StoreStep = {
  change: (db) =>
    db.run("update event set name = 'ask.told' where name = 'ask.spoken'"),
  id: "2026-12-09-ask-told",
  isBefore: isBeforeAskTold,
};

/** Every store step, in order; append only. Each before it has run on his store and gone. */
export const STORE_STEPS: readonly StoreStep[] = [
  deskAnchorsStep(),
  askToldStep,
];

/**
 * Runs each step the store at `path` still needs, in order: nothing for none at all or a checkout on the app's state.
 * Each behind its own dated copy (`backUpDb`), then in one transaction; a step that throws rolls back and throws, naming
 * its id, before any later step runs.
 */
export function runStoreSteps(
  path = DESK_STORE,
  state = LIFE_STATE_DIR,
  steps = STORE_STEPS
) {
  if (steps.length === 0 || !existsSync(path) || isAppState(state)) {
    return;
  }
  const db = openWritable(path, 5000, { strict: true });
  try {
    for (const step of steps) {
      if (!step.isBefore(db)) {
        continue;
      }
      backUpDb(path, `desk-before-${step.id}-`);
      try {
        db.transaction(() => step.change(db))();
      } catch (error) {
        throw new Error(`store step ${step.id}: ${errorOf(error).error}`, {
          cause: error,
        });
      }
      log("desk.store_step", { id: step.id, ok: true });
    }
  } finally {
    db.close();
  }
}
