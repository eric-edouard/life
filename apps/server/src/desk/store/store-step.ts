import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { DESK_STORE, LIFE_STATE_DIR } from "../../core/paths";
import { isAppState } from "../../core/platform";
import { backUpDb, openWritable } from "../../core/sqlite";
import {
  isBeforeAskTold,
  isBeforeRuntimeProfiles,
} from "../../desk-store/desk-shape";
import { projectMatterLog } from "../../memory/matters/matter-events";

// The desk's store steps (.claude/rules/memory.md, "A rename or a new field backfills"): only the desk helper runs them,
// at its start, in order; `openDesk` never migrates. A new step is appended to `STORE_STEPS`, nothing else: its new
// columns in `SCHEMA` make an older store old-shape (`desk-store/desk-shape.ts`) until it runs. Delete it once it has run
// on his store.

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

/**
 * The runtime-profiles step (#2443, his OK of 8 Dec 2026): each assignment a matter held only by its steps' anchors
 * (no `matter_id`, no intention's `ins_…` anchor) takes the matter its first mapped anchor names (`matter_id`, its
 * `matter_work` lease while open, and no anchor left: the matter is its whole subject); one whose steps map to no matter
 * keeps its anchors and holds nothing. The retired `personal` role becomes none, and `agent.project`, its index and the
 * empty `project_handoff` table go.
 */
export const runtimeProfilesStep = (matterLog?: string): StoreStep => ({
  change: (db) => {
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
    db.run("drop table if exists project_handoff");
  },
  id: "2026-12-08-runtime-profiles",
  isBefore: isBeforeRuntimeProfiles,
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
  runtimeProfilesStep(),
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
