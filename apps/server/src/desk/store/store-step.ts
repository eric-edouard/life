import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DESK_STORE, LIFE_STATE_DIR } from "../../core/paths";
import { isAppState } from "../../core/platform";
import { commitPaths } from "../../core/proc";
import { settings } from "../../core/settings";
import { openWritable } from "../../core/sqlite";
import { agentHomeOf, filtersOf } from "../../desk-store/desk-read";
import {
  GITHUB_WAIT_ROWS,
  hasColumn,
  hasTable,
  isBeforeAssignments,
  isBeforeDecisionTables,
  isBeforeFallbackModel,
  isBeforeFollowsAndStops,
  isBeforeGithubWaits,
  isBeforeMatterIds,
  isBeforeMoves,
  isBeforeRoleCheck,
  isBeforeRoles,
  isBeforeTurnInput,
  isBeforeTurnModel,
  isBeforeTurnSearchCost,
} from "../../desk-store/desk-shape";
import { backUpDb } from "../../host/export";
import type { EventFilter } from "../../records/registered-agent";
import {
  AGENT_INDEXES,
  AGENT_TABLE,
  DECISION_TABLES,
  MATTER_WORK_TABLE,
  MOVE_TABLES,
  ONE_AGENT_PER_ROLE,
  SCHEMA,
  TURN_INPUT_TABLE,
} from "./desk-store";

// The desk's store steps (.claude/rules/memory.md, "A rename or a new field backfills"), each with its own check and its own dated
// copy. `stepStore`, of the agents and matters plan (PR 1): an agent becomes an identity and a session, and its subject,
// wait, notes and end become its one assignment; anchors, turns and events are keyed by it. `stepRoles`, of the
// caretaker: the Personal agent's flag becomes a role (`personal`, `caretaker`). `stepTurnModel`, of model spending: a
// turn keeps the model it ran on (`turn.model`; older turns null). `stepMatterIds` (life#826): an assignment keeps the
// matter he chose. `stepMoves`, of decision 78: a move's tables and `turn.move`. `stepRoleCheck`, of the main session: the
// agents' role check goes, so a new role needs no step. `stepTurnSearchCost`, of spending: a turn keeps what its web searches cost, apart. `stepFollowsAndStops`, of v4.1: a thread entry keeps the ask a late reply follows, and a turn whether the spending stop ended it inside. `stepGithubWaits`, of GitHub leaving: an assignment's wait keeps every filter but `github_activity`. `stepFallbackModel`, of round 5: a fallback keeps the model and effort it left. `stepTurnInput`: what each turn was handed moves into one ledger (`turn_input`). Only the desk helper runs them, at its
// start, in that order (any order ends in one shape); `openDesk` never migrates. Delete each once it has run on his store.

/** The tables rebuilt: renamed aside, made again in the new shape (`SCHEMA`), filled, then dropped. */
const REBUILT = ["agent", "session", "event", "turn", "anchor"];

/** A migrated agent's assignment id: its own hex kept, so a second run writes the same notes files. */
const asgOf = (agentColumn: string) => `'asg_' || substr(${agentColumn}, 5)`;

/** Each column list of the new rows, from the old tables (`old_<name>`), in one transaction. */
const COPY = [
  `insert into agent (id, brief, runtime, folder, project, model, effort, session, link, status, name, role, created_at, ended_at, outcome, stopped_at)
    select id, brief, runtime, folder, project, model, effort, session, link, status, null, null, created_at, ended_at, outcome, stopped_at from old_agent`,
  // An agent's wait was due at `created_at` with none set (`nextWakeOf`'s fallback): an open assignment holds it as its deadline.
  `insert into assignment (id, agent_id, opened_at, opened_by, said, wait_events, wait_until, wait_reason, wait_is_default, notes_path, closed_at, outcome, why_not_started)
    select ${asgOf("id")}, id, created_at, case when is_handed_out = 1 then 'desk' else 'owner' end, null, wait_events,
      case when status in ('ended', 'handed_over') then wait_until else coalesce(wait_until, created_at) end,
      wait_reason, wait_is_default, ?1 || '/assignments/' || ${asgOf("id")} || '/NOTES.md',
      case when status in ('ended', 'handed_over') then coalesce(ended_at, created_at) end,
      case when status in ('ended', 'handed_over') then outcome end, why_not_started from old_agent`,
  `insert into session (agent_id, runtime, ref, link, started_at, ended_at, why_ended, context_at_first_call)
    select agent_id, runtime, ref, link, started_at, ended_at, why_ended, context_at_first_call from old_session`,
  `insert into event (assignment_id, event_id, name, payload, received_at, consumed_at, dropped_at)
    select ${asgOf("agent_id")}, event_id, name, payload, received_at, consumed_at, dropped_at from old_event order by rowid`,
  `insert into turn (id, agent_id, assignment_id, session, cause, started_at, begun_at, heard_at, reminded_at, ended_at, outcome, tokens_in, tokens_cached, tokens_out, context_used)
    select id, agent_id, ${asgOf("agent_id")}, session, cause, started_at, begun_at, heard_at, reminded_at, ended_at, outcome, tokens_in, tokens_cached, tokens_out, context_used from old_turn`,
  `insert into anchor (assignment_id, step, added_at)
    select ${asgOf("agent_id")}, step, added_at from old_anchor order by rowid`,
];

/** Why the step can't run on `db`, naming what is missing: no agents repo, or an active or stopped project agent's home missing in it. */
function refusalOf(db: Database, agentsRepo: string | undefined) {
  if (!agentsRepo) {
    return "desk.agentsRepo is not set";
  }
  const missing = db
    .query<{ folder: string; id: string; project: string | null }, []>(
      "select id, folder, project from agent where project is not null and status in ('active', 'stopped')"
    )
    .all()
    .flatMap((a) => {
      const home = agentHomeOf(agentsRepo, a);
      return home && existsSync(home) ? [] : [`${a.id}'s home ${home}`];
    });
  return missing.length > 0 ? `missing: ${missing.join(", ")}` : null;
}

/**
 * The columns a store made before them lacks, each with what its older rows held (the old `ensureColumn` steps, carried
 * here once): an older store migrates like a newer one.
 */
const LATE_COLUMNS = [
  ["turn", "begun_at", "text", "update turn set begun_at = started_at"],
  // An agent never started was its outcome's "not started: " prefix (`glob` keeps case: its own words stay its outcome).
  [
    "agent",
    "why_not_started",
    "text",
    "update agent set why_not_started = substr(outcome, 14), outcome = null where outcome glob 'not started: *'",
  ],
  ["agent", "stopped_at", "text"],
  ["agent", "is_handed_out", "integer not null default 0"],
  ["session", "context_at_first_call", "integer"],
  ["turn", "context_used", "integer"],
] as const;

function addLateColumns(db: Database) {
  for (const [table, column, ddl, backfill] of LATE_COLUMNS) {
    if (!hasColumn(db, table, column)) {
      db.run(`alter table ${table} add column ${column} ${ddl}`);
      if (backfill) {
        db.run(backfill);
      }
    }
  }
}

/** Writes each agent's notes to its assignment's file in `agentsRepo` and commits those files alone there (nothing to commit on a second run). */
function writeNotesFiles(db: Database, agentsRepo: string) {
  const notes = db
    .query<{ notes: string; path: string }, []>(
      `select notes, 'assignments/' || ${asgOf("id")} || '/NOTES.md' as path from agent where notes <> ''`
    )
    .all();
  for (const n of notes) {
    mkdirSync(dirname(join(agentsRepo, n.path)), { recursive: true });
    writeFileSync(join(agentsRepo, n.path), n.notes);
  }
  commitPaths(
    agentsRepo,
    notes.map((n) => n.path),
    "desk: each agent's notes as its assignment's file"
  );
}

/**
 * Reshapes the desk's store at `path` once: nothing for a store already in the new shape, none at all, or a checkout on
 * the app's state; refused (throws, nothing changed) without `agentsRepo` or a project agent's home. Before it, the
 * dated copy (`backUpDb`, one per step); then, in one transaction, its late columns, the notes files (committed), then the
 * tables (a failure rolls back to the old shape, which `openDesk` refuses). What it did.
 */
export function stepStore(
  path = DESK_STORE,
  state = LIFE_STATE_DIR,
  agentsRepo = settings().desk?.agentsRepo
) {
  if (!existsSync(path) || isAppState(state)) {
    return "skipped";
  }
  const db = openWritable(path, 5000, { strict: true });
  try {
    if (!isBeforeAssignments(db)) {
      return "in shape";
    }
    const refused = refusalOf(db, agentsRepo);
    if (refused || !agentsRepo) {
      throw new Error(`desk store step refused: ${refused}`);
    }
    backUpDb(path, "desk-before-assignments-");
    db.transaction(() => {
      addLateColumns(db);
      writeNotesFiles(db, agentsRepo);
      for (const t of REBUILT) {
        db.run(`alter table ${t} rename to old_${t}`);
      }
      db.run(SCHEMA);
      for (const sql of COPY) {
        db.run(sql, sql.includes("?1") ? [agentsRepo] : []);
      }
      for (const t of REBUILT) {
        db.run(`drop table old_${t}`);
      }
      // Its indexes, whose names the old tables held until dropped.
      db.run(SCHEMA);
    })();
    return "migrated";
  } finally {
    db.close();
  }
}

/**
 * Runs one later store step on the store at `path`, once: nothing for a store past it (`isBefore` false), none at all,
 * or a checkout on the app's state. Behind its own dated copy (`backUpDb`, `prefix`), then `change` in one transaction.
 * A step making an index makes its own: the whole `SCHEMA` names columns a later step adds, so the steps run in any order.
 * What it did.
 */
function stepOnce(
  path: string,
  state: string,
  isBefore: (db: Database) => boolean,
  prefix: string,
  change: (db: Database) => void
) {
  if (!existsSync(path) || isAppState(state)) {
    return "skipped";
  }
  const db = openWritable(path, 5000, { strict: true });
  try {
    if (!isBefore(db)) {
      return "in shape";
    }
    backUpDb(path, prefix);
    db.transaction(() => change(db))();
    return "migrated";
  } finally {
    db.close();
  }
}

/** Gives the store's agents their roles (`stepOnce`): `role` added, the Personal agent's flag carried into it, the flag and its index dropped. */
export const stepRoles = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(path, state, isBeforeRoles, "desk-before-roles-", (db) => {
    db.run("drop index if exists one_personal_agent");
    db.run("alter table agent add column role text");
    db.run("update agent set role = 'personal' where is_personal = 1");
    db.run("alter table agent drop column is_personal");
    db.run(ONE_AGENT_PER_ROLE);
  });

/** Gives the store's turns their model (`stepOnce`): `turn.model` added, null on every older turn (what they ran on was not kept: they have no `equivalent`). */
export const stepTurnModel = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(path, state, isBeforeTurnModel, "desk-before-turn-model-", (db) =>
    db.run("alter table turn add column model text")
  );

/**
 * Gives the store's assignments the matter he chose (`stepOnce`): `matter_id` added, null on every older row (no choice
 * was kept; the finder's own pick would add nothing).
 */
export const stepMatterIds = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(path, state, isBeforeMatterIds, "desk-before-matter-ids-", (db) =>
    db.run("alter table assignment add column matter_id text")
  );

/** Gives the store a move's tables (`MOVE_TABLES`, each only when missing) and `turn.move` (`stepOnce`, decision 78). */
export const stepMoves = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(path, state, isBeforeMoves, "desk-before-moves-", (db) => {
    db.run(MOVE_TABLES);
    if (!hasColumn(db, "turn", "move")) {
      db.run("alter table turn add column move text");
    }
  });

/**
 * Gives the store's turns what their web searches cost (`stepTurnSearchCost`, his yes of 22 Nov 2026): `turn.search_usd`
 * added, null on every older turn (none ran on pi, the one runtime with Life's search).
 */
export const stepTurnSearchCost = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(
    path,
    state,
    isBeforeTurnSearchCost,
    "desk-before-turn-search-cost-",
    (db) => db.run("alter table turn add column search_usd real")
  );

/**
 * Gives the store's thread entries the ask a late reply follows and its turns whether the spending stop ended them
 * inside (`stepFollowsAndStops`, v4.1): `thread_entry.follows` and `turn.stopped_spending` added, each only when
 * missing, null on every older row (no late reply was kept; no turn was stopped inside).
 */
export const stepFollowsAndStops = (
  path = DESK_STORE,
  state = LIFE_STATE_DIR
) =>
  stepOnce(
    path,
    state,
    isBeforeFollowsAndStops,
    "desk-before-follows-and-stops-",
    (db) => {
      // A store from before the thread has no `thread_entry`: `SCHEMA` makes it whole when the store opens.
      if (
        hasColumn(db, "thread_entry", "id") &&
        !hasColumn(db, "thread_entry", "follows")
      ) {
        db.run("alter table thread_entry add column follows integer");
      }
      if (!hasColumn(db, "turn", "stopped_spending")) {
        db.run("alter table turn add column stopped_spending integer");
      }
    }
  );

/**
 * Gives the store's fallbacks the model and effort the agent left (`stepFallbackModel`, his yes of 4 Dec 2026): `runtime_fallback.from_model`
 * and `from_effort` added, null on every older row (its trip home takes the runtime's default, as before).
 */
export const stepFallbackModel = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(
    path,
    state,
    isBeforeFallbackModel,
    "desk-before-fallback-model-",
    (db) => {
      db.run("alter table runtime_fallback add column from_model text");
      db.run("alter table runtime_fallback add column from_effort text");
    }
  );

/** A stored filter, as an older store holds it: `EventFilter`, and the `repo` GitHub left. */
type StoredFilter = EventFilter & { repo?: string };

/**
 * Strips GitHub from every stored wait (`stepOnce`, his word of 30 Nov 2026): `github_activity` leaves each filter's
 * channels; repo-specific filters and filters left with no channel go. If none remain, the open wait is due now.
 */
export const stepGithubWaits = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(
    path,
    state,
    isBeforeGithubWaits,
    "desk-before-github-waits-",
    (db) => {
      const rows = db
        .query<{ id: string; wait_events: string }, []>(GITHUB_WAIT_ROWS)
        .all();
      for (const row of rows) {
        // A repo-specific filter only ever matched GitHub, even with other channels.
        const filters = filtersOf(row).flatMap(
          ({ repo, ...filter }: StoredFilter) => {
            const channels = filter.channels?.filter(
              (channel) => channel !== "github_activity"
            );
            return repo !== undefined || channels?.length === 0
              ? []
              : [{ ...filter, ...(channels && { channels }) }];
          }
        );
        db.run(
          "update assignment set wait_events = ?, wait_until = case when ? = 0 and closed_at is null then min(wait_until, opened_at) else wait_until end where id = ?",
          [JSON.stringify(filters), filters.length, row.id]
        );
      }
    }
  );

/**
 * Rebuilds the store's agents without the role check (`stepOnce`): the roles are code's one list (`AgentRole`), so the
 * main session's role, and any after it, needs no step. Every row kept, column by column, and its indexes made again.
 */
export const stepRoleCheck = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(path, state, isBeforeRoleCheck, "desk-before-role-check-", (db) => {
    const columns = db
      .query<{ name: string }, []>(
        "select name from pragma_table_info('agent')"
      )
      .all()
      .map((c) => c.name)
      .join(", ");
    db.run("alter table agent rename to old_agent");
    db.run(AGENT_TABLE);
    db.run(`insert into agent (${columns}) select ${columns} from old_agent`);
    // Its indexes went with the old table.
    db.run("drop table old_agent");
    db.run(AGENT_INDEXES);
  });

/**
 * Moves what each turn was handed into the turn-input ledger (`stepTurnInput`, `TURN_INPUT_TABLE`), losing nothing: an
 * open turn's events (`turn_event`), his words steered in that no refusal applied (`steered_word`) left unapplied; the
 * rest of each event's hand count (`event.handed`) as applied rows on its assignment's latest ended turns; each matter
 * step an assignment was shown (`handed_step`) on its latest ended turn. Never on an open turn: a turn that then ends
 * would consume an event it never saw, or one that fails would forget the steps. Then the three tables and the column go.
 */
export const stepTurnInput = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(path, state, isBeforeTurnInput, "desk-before-turn-input-", (db) => {
    db.run(TURN_INPUT_TABLE);
    db.run(`insert or ignore into turn_input (turn_id, source, ref, handed_at, applied_at)
      select e.turn_id, 'event', e.event_id || '@' || e.received_at, t.started_at, case when w.turn_id is null then t.started_at end
      from turn_event e join turn t on t.id = e.turn_id
      left join steered_word w on w.turn_id = e.turn_id and w.event_rowid = e.event_rowid`);
    db.run(`insert or ignore into turn_input (turn_id, source, ref, handed_at, applied_at)
      select t.id, 'event', e.event_id || '@' || e.received_at, t.started_at, t.started_at
      from event e join (select id, assignment_id, started_at, row_number() over (partition by assignment_id order by id desc) as n from turn where ended_at is not null) t
        on t.assignment_id = e.assignment_id
        and t.n <= e.handed - (select count(*) from turn_event te where te.event_id = e.event_id and te.received_at = e.received_at)`);
    db.run(`insert or ignore into turn_input (turn_id, source, ref, handed_at, applied_at)
      select max(t.id), 'step', h.step, max(t.started_at), max(t.started_at)
      from handed_step h join turn t on t.assignment_id = h.assignment_id and t.ended_at is not null group by h.assignment_id, h.step`);
    for (const table of ["turn_event", "steered_word", "handed_step"]) {
      db.run(`drop table ${table}`);
    }
    db.run("alter table event drop column handed");
  });

/**
 * Names an agent's decisions as decisions (his yes of 6 Dec 2026, `stepDecisionTables`): `card` becomes
 * `decision_owner` and `spending_stop_card` `spending_stop_decision`, every row copied, then the old tables and index go.
 * Copied, never renamed: a reader may already have made the new, empty tables from `SCHEMA`.
 */
export const stepDecisionTables = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(
    path,
    state,
    isBeforeDecisionTables,
    "desk-before-decision-tables-",
    (db) => {
      db.run(DECISION_TABLES);
      db.run(
        "insert or ignore into decision_owner (decision_id, assignment_id) select decision_id, assignment_id from card"
      );
      db.run("drop table card");
      // An older store has no spending stops yet (they came in #1994).
      if (hasTable(db, "spending_stop_card")) {
        db.run(`insert or ignore into spending_stop_decision (decision_id, assignment_id, turn_id, approve_option, asked_at)
        select decision_id, assignment_id, turn_id, approve_option, asked_at from spending_stop_card`);
        db.run("drop table spending_stop_card");
      }
    }
  );

/**
 * Adds `matter_work` (`MATTER_WORK_TABLE`, #2443) and backfills one row per open matter assignment (`matter_id` set,
 * agent active or stopped): `running` while a turn is open on it, `parked` when its agent is stopped, else `idle`,
 * carrying its latest ended turn's outcome and instant.
 */
export const stepMatterWork = (path = DESK_STORE, state = LIFE_STATE_DIR) =>
  stepOnce(
    path,
    state,
    (db) => hasTable(db, "assignment") && !hasTable(db, "matter_work"),
    "desk-before-matter-work-",
    (db) => {
      db.run(MATTER_WORK_TABLE);
      db.run(`insert or ignore into matter_work (matter_id, agent_id, session, lease, last_result, last_turn_at)
        select s.matter_id, s.agent_id,
          coalesce(a.session, (select t.session from turn t where t.assignment_id = s.id and t.session is not null order by t.id desc limit 1)),
          case
            when exists (select 1 from turn t where t.assignment_id = s.id and t.ended_at is null) then 'running'
            when a.status = 'stopped' then 'parked'
            else 'idle'
          end,
          (select t.outcome from turn t where t.assignment_id = s.id and t.ended_at is not null order by t.id desc limit 1),
          (select t.ended_at from turn t where t.assignment_id = s.id and t.ended_at is not null order by t.id desc limit 1)
        from assignment s join agent a on a.id = s.agent_id
        where s.matter_id is not null and s.closed_at is null and a.status in ('active', 'stopped')
        order by a.status = 'active' desc, s.opened_at desc`);
    }
  );
