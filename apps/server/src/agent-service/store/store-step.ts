import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { eventRefOf } from "../../agent-service-reads/agent-service-read";
import {
  SCHEMA_BEFORE_TURN_INDEX,
  SPENDING_MATTER_AT_UPGRADE_PREFIX,
  TURN_MATTER_INDEX,
} from "../../agent-service-reads/agent-service-schema";
import {
  isBeforeAgentServiceAnchors,
  isBeforeAskTold,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { AGENT_SERVICE_STORE, LIFE_STATE_DIR } from "../../core/paths";
import { isAppState } from "../../core/platform";
import { backUpDb, openWritable } from "../../core/sqlite";
import { projectMatterLog } from "../../memory/matters/matter-events";
import {
  closeOpenAssignment,
  endWhenIdle,
  writing,
} from "./agent-service-writes";

// The agent service's store steps (.claude/rules/memory.md, "A rename or a new field backfills"): only the agent service helper runs them,
// at its start, in order; `openAgentServiceStore` never migrates. Step n is `STORE_STEPS[n - 1]`; a store at version n
// (`pragma user_version`) has run steps 1..n. Every change to `SCHEMA` is one step appended here, `STORE_VERSION` raised
// with it, the same change made by both; steps are kept forever, so a restored older copy runs the ones it misses.
// Written baseline: version 0 is the store's shape before the 9 Dec 2026 steps (`isBeforeAgentServiceAnchors`'); an unstamped
// store runs only the steps its `isBefore` probes say it needs, then is stamped. A copy older than version 0 (its columns
// match no version) is refused by `openAgentServiceStore` and the readers (`NOT_MIGRATED`), never misread.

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
 * first, so nothing resumes it; an active agent's through `closeOpenAssignment` (it gives back, and ends the agent when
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
    if (closeOpenAssignment(db, id, { outcome: UNMAPPED_OUTCOME })) {
      continue;
    }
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

/**
 * The desk-anchors step (#2655, #2707, #2385, #2425; his yes of 9 Dec 2026), with the runtime-profiles change it took in
 * (#2443, his OK of 8 Dec 2026): each assignment a matter held only by its steps' anchors takes that matter
 * (`bindMappedAnchors`); one whose steps map to no matter is closed (`closeUnmapped`); every anchor but an intention's
 * goes. The retired `personal` role becomes none; `agent.project`, its index, the empty `project_handoff` table, the
 * unread `answerer_event` table and the unused `assignment.plan_done`, `plan_total` and `plan_now` go. A thread entry gains `told`. The turn-input rows of settled events go.
 */
export const agentServiceAnchorsStep = (matterLog?: string): StoreStep => ({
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
  isBefore: isBeforeAgentServiceAnchors,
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

/** Step 3's indexes, each made once (`if not exists`): the tick's and the ask's reads (`agent-service-query-plans.test.ts`). */
const STORE_INDEXES = [
  "event_by_assignment_name on event (assignment_id, name)",
  "turn_by_session_ended on turn (session, ended_at)",
  "turn_by_assignment_started on turn (assignment_id, started_at)",
  "thread_entry_by_turn on thread_entry (turn_id)",
  "thread_entry_settings_offer on thread_entry (id) where instr(answer, '```life:settings') > 0",
  "thread_entry_reacted_at on thread_entry (unixepoch(json_extract(reactions, '$[#-1].at'))) where reactions != '[]' and deleted_at is null",
  "main_question_by_assignment on main_question (assignment_id)",
  "decision_owner_by_assignment on decision_owner (assignment_id)",
  "life_work_follow_untold on life_work_follow (id) where told_at is null",
  "assignment_by_opened on assignment (opened_by, opened_at)",
  "assignment_by_closed_matter on assignment (closed_at, matter_id)",
];

/** The store-indexes step (B-DESK, 10 Dec 2026): indexes only; SQLite builds them from the rows there. */
export const storeIndexesStep: StoreStep = {
  change: (db: Database): void => {
    for (const index of STORE_INDEXES) {
      db.run(`create index if not exists ${index}`);
    }
  },
  id: "2026-12-10-store-indexes",
  isBefore: (db: Database): boolean =>
    STORE_INDEXES.some(
      (index: string): boolean =>
        db
          .query(
            "select 1 from sqlite_master where type = 'index' and name = ?"
          )
          .get(index.split(" ")[0] ?? "") === null
    ),
};

/** Every table and index `SCHEMA` names. */
const SCHEMA_NAMES = [
  ...SCHEMA_BEFORE_TURN_INDEX.matchAll(
    /create (?:unique )?(?:table|index) if not exists (?<name>\w+)/gu
  ),
].map((m) => m.groups?.name ?? "");

/**
 * The schema-complete step (parity audit M1, 11 Dec 2026): #2981's indexes and any table of `SCHEMA` (`role_runtime_seen`)
 * a store last opened before them lacks, made from `SCHEMA` itself (every statement `if not exists`). No row changes.
 */
export const schemaCompleteStep: StoreStep = {
  change: (db: Database): void => {
    db.run(SCHEMA_BEFORE_TURN_INDEX);
  },
  id: "2026-12-11-schema-complete",
  isBefore: (db: Database): boolean =>
    SCHEMA_NAMES.some(
      (name: string): boolean =>
        db.query("select 1 from sqlite_master where name = ?").get(name) ===
        null
    ),
};

/** Old assignments may have changed matters. Preserve their cap at upgrade without attributing any old turn or approval. */
const isBeforeTurnMatter = (db: Database): boolean =>
  db
    .query("select 1 from pragma_table_info('turn') where name = 'matter_id'")
    .get() === null;

export const turnMatterStep: StoreStep = {
  change(db: Database): void {
    if (isBeforeTurnMatter(db)) {
      db.run("alter table turn add column matter_id text");
      db.run(
        `insert into cursor (name, value)
        select ? || id, matter_id from assignment where matter_id is not null
        and exists (select 1 from turn where assignment_id = assignment.id)`,
        [SPENDING_MATTER_AT_UPGRADE_PREFIX]
      );
    }
    db.run(TURN_MATTER_INDEX);
  },
  id: "2026-12-12-turn-matter",
  isBefore: (db: Database): boolean =>
    isBeforeTurnMatter(db) ||
    db
      .query(
        "select 1 from sqlite_master where type = 'index' and name = 'turn_by_matter'"
      )
      .get() === null,
};

/** Every store step, in order: step n is the n-th. Append only, never delete; its length is `STORE_VERSION`. */
export const STORE_STEPS: readonly StoreStep[] = [
  agentServiceAnchorsStep(),
  askToldStep,
  storeIndexesStep,
  schemaCompleteStep,
  turnMatterStep,
];

/**
 * Brings the store at `path` to the last of `steps`: nothing for none at all or a checkout on the app's state. Step n
 * runs when the store's version is below n and its probe says it is needed, behind its own dated copy (`backUpDb`), in
 * one transaction that also stamps the store n; one not needed only stamps. A step that throws rolls back and throws,
 * naming its id, before any later step runs.
 */
export function runStoreSteps(
  path = AGENT_SERVICE_STORE,
  state = LIFE_STATE_DIR,
  steps = STORE_STEPS
) {
  if (steps.length === 0 || !existsSync(path) || isAppState(state)) {
    return;
  }
  const db = openWritable(path, 5000, { strict: true });
  try {
    const done = storeVersionOf(db);
    for (const [i, step] of steps.slice(done).entries()) {
      const n = done + i + 1;
      const isNeeded = step.isBefore(db);
      if (isNeeded) {
        backUpDb(path, `desk-before-${step.id}-`);
      }
      try {
        writing(db, () => {
          if (isNeeded) {
            step.change(db);
          }
          db.run(`pragma user_version = ${n}`);
        });
      } catch (error) {
        throw new Error(`store step ${step.id}: ${errorOf(error).error}`, {
          cause: error,
        });
      }
      log("desk.store_step", {
        id: step.id,
        ok: true,
        ran: isNeeded,
        version: n,
      });
    }
  } finally {
    db.close();
  }
}
