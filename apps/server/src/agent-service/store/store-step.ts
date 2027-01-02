import type { Database } from "bun:sqlite";
import { existsSync, rmSync } from "node:fs";

import {
  columnsOf,
  hasTable,
  STORE_VERSION,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  PI_FLASH,
  RETIRED_RUNTIME_INSTANCES,
} from "../../core/model-selection";
import { AGENT_SERVICE_STORE, LIFE_STATE_DIR } from "../../core/paths";
import { isAppState, isPathInAppState } from "../../core/platform";
import { backUpDb, openReadOnly, openWritable } from "../../core/sqlite";
import { RETIRED_RUNTIMES } from "../contracts/contract";
import {
  checkpointToRollbackJournal,
  openAgentServiceStore,
  writing,
} from "./agent-service-writes";
import { answersWithRetiredBlocks } from "./retired-blocks";

// The agent service's store steps (.claude/rules/memory.md): post-v8 schema changes append one numbered step
// here and bump `STORE_VERSION`. Pre-v8 stores are never auto-migrated at startup: `openAgentServiceStore` refuses
// them (`NOT_MIGRATED`).

/** One change to the store's shape: whether a store still needs it, and the change, run in one transaction. */
export interface StoreStep {
  change: (db: Database) => void;
  id: string;
  isBefore: (db: Database) => boolean;
}

const hasColumn = (db: Database, table: string, column: string): boolean =>
  db
    .query("select 1 from pragma_table_info(?) where name = ?")
    .get(table, column) !== null;

const RETIRED_T3_TABLES = [
  "t3_thread",
  "life_work_handoff",
  "life_work_follow",
] as const;

/**
 * When the fix that keeps cache reads out of a turn's `tokens_in` was merged (#3538): no install ran it before. A T3
 * Codex turn ended earlier counted its cache reads in its input, and spending counted them twice.
 */
const T3_CACHE_FIX_MERGED_AT = "2026-12-18T16:40:15.000Z";

/**
 * The ended T3 Codex turns written before that fix, as they still read: their input holds its cache reads, so it is
 * never below them. Pi's turns subtracted them at settlement before the fix, and Claude's ran only after it.
 */
const T3_CACHE_COUNTED_TWICE = `from turn where ended_at is not null and julianday(ended_at) < julianday('${T3_CACHE_FIX_MERGED_AT}')
  and tokens_cached > 0 and tokens_in >= tokens_cached
  and exists (select 1 from session s where s.ref = turn.session and s.runtime = 'codex' and s.link like 't3-thread:%')`;

/** Every stored runtime name, as the T3 instance it ran on: one `case` over `col` (`RETIRED_RUNTIME_INSTANCES`). */
const instanceCaseOf = (col: string) =>
  `case ${col} ${Object.entries(RETIRED_RUNTIME_INSTANCES)
    .map(([name, i]) => `when '${name}' then '${i.instanceId}'`)
    .join(" ")} else ${col} end`;

/** An effort `effort` stored beside runtime `runtime`, as T3's options of that instance (a JSON array), else null. */
const optionsCaseOf = (runtime: string, effort: string) =>
  `case when ${effort} is null then null ${Object.entries(
    RETIRED_RUNTIME_INSTANCES
  )
    .map(
      ([name, i]) =>
        `when ${runtime} = '${name}' then json_array(json_object('id', '${i.effort}', 'value', ${effort}))`
    )
    .join(" ")} else null end`;

const RUNTIME_COLUMNS = [
  ["agent", "runtime"],
  ["session", "runtime"],
  ["turn", "runtime"],
  ["move", "to_runtime"],
  ["move", "from_runtime"],
] as const;

/** Pi's retired v0.10 alias. Keep every explicit T3 model slug. */
const isRetiredModel = (runtime: string, model: string) =>
  `(${runtime} = 'pi' and ${model} = 'flash')`;

const MODEL_COLUMNS = [
  ["agent", "runtime", "model"],
  ["move", "from_runtime", "from_model"],
] as const;

/** Post-v8 live store steps; pre-v8 conversion stays explicit and offline. */
export const STORE_STEPS: readonly StoreStep[] = [
  {
    change: (db) => {
      for (const table of RETIRED_T3_TABLES) {
        db.run(`drop table if exists ${table}`);
      }
    },
    id: "drop-t3-life-work",
    isBefore: (db) => RETIRED_T3_TABLES.some((table) => hasTable(db, table)),
  },
  {
    change: (db) => {
      const at = clock().toISOString();
      db.run(
        "update assignment set closed_at = ?, outcome = 'caretaker role retired' where closed_at is null and agent_id in (select id from agent where role = 'caretaker')",
        [at]
      );
      db.run(
        "update agent set status = 'ended', ended_at = ?, outcome = 'caretaker role retired' where role = 'caretaker' and status in ('active', 'stopped')",
        [at]
      );
      db.run("delete from role_runtime_seen where role = 'caretaker'");
      db.run("delete from cursor where name = 'complaints'");
    },
    id: "retire-caretaker",
    isBefore: (db) =>
      db
        .query(
          "select 1 from agent where role = 'caretaker' and status in ('active', 'stopped') limit 1"
        )
        .get() !== null ||
      db
        .query(
          "select 1 from role_runtime_seen where role = 'caretaker' limit 1"
        )
        .get() !== null ||
      db
        .query("select 1 from cursor where name = 'complaints' limit 1")
        .get() !== null,
  },
  {
    // Old entries truly lack acts: no backfill.
    change: (db) => {
      db.run(
        "alter table thread_entry add column acts text not null default '[]'"
      );
    },
    id: "thread-entry-acts",
    isBefore: (db) =>
      hasTable(db, "thread_entry") &&
      db
        .query(
          "select 1 from pragma_table_info('thread_entry') where name = 'acts'"
        )
        .get() === null,
  },
  {
    // Rows from before agents ran on the embedded T3 (the owner's yes of 18 Dec 2026): their runtime blocks and
    // `turn.search_usd`, which nothing writes now. Every turn keeps its row and other columns.
    change: (db) => {
      db.run(
        `delete from runtime_block where runtime in (${RETIRED_RUNTIMES.map(() => "?").join(", ")})`,
        [...RETIRED_RUNTIMES]
      );
      if (hasColumn(db, "turn", "search_usd")) {
        db.run("alter table turn drop column search_usd");
      }
    },
    id: "drop-retired-runtimes",
    isBefore: (db) =>
      hasColumn(db, "turn", "search_usd") ||
      db
        .query(
          `select 1 from runtime_block where runtime in (${RETIRED_RUNTIMES.map(() => "?").join(", ")}) limit 1`
        )
        .get(...RETIRED_RUNTIMES) !== null,
  },
  {
    // Retired: added runtimes' own session ids, which `drop-native-session` drops again. Kept in place for the numbering.
    change: () => undefined,
    id: "native-session",
    isBefore: () => false,
  },
  {
    // The owner's yes of 18 Dec 2026 ("Rewrite them"): those turns' input without its cache reads, as every turn since
    // holds it, so their spending reads right. Run once by the version; an open turn has no usage and is never one.
    change: (db) => {
      db.run(
        `update turn set tokens_in = tokens_in - tokens_cached where id in (select id ${T3_CACHE_COUNTED_TWICE})`
      );
    },
    id: "t3-cache-counted-once",
    isBefore: (db) =>
      db.query(`select 1 ${T3_CACHE_COUNTED_TWICE} limit 1`).get() !== null,
  },
  {
    // Until each agent's instructions went to its own thread (§1 of `plan/2026-12-18-finish-t3.md`), every agent's brief
    // shared one provider file that Codex rereads on resume: on 18 Dec 2026 a worker's history took in another agent's
    // identity. So no session opened before resumes; each agent's next turn starts a fresh one, told its work from the
    // store. The owner's word of 19 Dec 2026: "hard migrations if needed". Delete once run on his installations.
    change: (db) => {
      // Open sessions, and those a runtime switch parked to reopen later (`parkedSessionOf`); a move's rollback
      // reopens its `from_session`, so none is kept.
      db.run(
        "update session set ended_at = coalesce(ended_at, ?), why_ended = 'shared instructions' where ended_at is null or why_ended in ('runtime', 'fallback')",
        [clock().toISOString()]
      );
      db.run(
        "update agent set session = null, link = null where session is not null"
      );
      db.run(
        "update move set from_session = null, from_link = null where from_session is not null"
      );
    },
    id: "end-shared-instruction-sessions",
    isBefore: (db) =>
      [
        "select 1 from agent where session is not null limit 1",
        "select 1 from session where ended_at is null or why_ended in ('runtime', 'fallback') limit 1",
        "select 1 from move where from_session is not null limit 1",
      ].some((q) => db.query(q).get() !== null),
  },
  {
    // T3's tool hooks name an act by T3's thread, the turn's own session: no runtime's own id needs mapping. Earlier
    // acts named by a runtime's own id lose their turn in the action log (their lines stay). Delete once run on his
    // installations.
    change: (db) => {
      db.run("drop table native_session");
    },
    id: "drop-native-session",
    isBefore: (db) => hasTable(db, "native_session"),
  },
  {
    // What a turn's delegated tasks cost (`delegatedUsd`): a column no earlier turn had, null on them.
    change: (db) => {
      db.run("alter table turn add column delegated_usd real");
    },
    id: "turn-delegated-usd",
    isBefore: (db) => !hasColumn(db, "turn", "delegated_usd"),
  },
  {
    // Agents run on a T3 selection, as T3 names it (an instance, a model, its options; `core/model-selection.ts`), never a
    // runtime name of Life's, and nothing falls back (the owner's word of 19 Dec 2026: "hard migrations if needed").
    // Each stored runtime name becomes its T3 instance id; an effort becomes that instance's option; an agent the
    // fallback moved to pi goes back to its own runtime, model and effort (its pi session ended; one with an open turn
    // stays, his to move) and the fallback's table goes; the roles' last-seen settings are forgotten, so their next look
    // only records.
    change: (db) => {
      if (hasTable(db, "runtime_fallback")) {
        const home = `select agent_id from runtime_fallback f join agent a on a.id = f.agent_id
          where a.runtime = 'pi' and a.status != 'ended'
          and not exists (select 1 from turn t where t.agent_id = a.id and t.ended_at is null)`;
        db.run(
          `update session set ended_at = ?, why_ended = 'runtime' where ended_at is null and agent_id in (${home})`,
          [clock().toISOString()]
        );
        db.run(
          `update agent set (runtime, model, effort, session, link) = (select f.from_runtime, f.from_model, f.from_effort, null, null
            from runtime_fallback f where f.agent_id = agent.id) where id in (${home})`
        );
      }
      db.run("alter table agent add column options text");
      db.run(
        `update agent set options = ${optionsCaseOf("runtime", "effort")}`
      );
      db.run("alter table agent drop column effort");
      db.run("alter table move add column from_options text");
      db.run(
        `update move set from_options = ${optionsCaseOf("from_runtime", "from_effort")}`
      );
      db.run("alter table move drop column from_effort");
      for (const [table, col] of RUNTIME_COLUMNS) {
        db.run(`update ${table} set ${col} = ${instanceCaseOf(col)}`);
      }
      db.run("delete from runtime_block");
      db.run("delete from role_runtime_seen");
      db.run("drop table if exists runtime_fallback");
    },
    id: "selections-from-runtimes",
    isBefore: (db) =>
      hasColumn(db, "agent", "effort") || hasTable(db, "runtime_fallback"),
  },
  {
    // Siri's asks go to the main session as his (the owner's ruling of 19 Dec 2026): the `siri` role is retired, its
    // agent ended with its assignments and session; its thread entries stay his asks. Delete once run on his installations.
    change: (db) => {
      const at = clock().toISOString();
      const siri = "select id from agent where role = 'siri'";
      db.run(
        `update assignment set closed_at = ?, outcome = 'siri role retired' where closed_at is null and agent_id in (${siri})`,
        [at]
      );
      db.run(
        `update session set ended_at = ?, why_ended = 'siri role retired' where ended_at is null and agent_id in (${siri})`,
        [at]
      );
      db.run(
        "update agent set status = 'ended', ended_at = ?, outcome = 'siri role retired', session = null, link = null where role = 'siri' and status in ('active', 'stopped')",
        [at]
      );
      db.run("delete from role_runtime_seen where role = 'siri'");
    },
    id: "retire-siri",
    isBefore: (db) =>
      db
        .query(
          "select 1 from agent where role = 'siri' and status in ('active', 'stopped') union all select 1 from role_runtime_seen where role = 'siri' limit 1"
        )
        .get() !== null,
  },
  {
    // A running turn's task list, for the phone's overview of agents' work (21 Dec 2026): a new table, nothing converted.
    change: (db) => {
      db.run(
        "create table if not exists turn_plan (turn_id integer primary key, done integer not null, total integer not null, running text, at text not null)"
      );
    },
    id: "turn-plan",
    isBefore: (db) => !hasTable(db, "turn_plan"),
  },
  {
    // The wake whose live words he sent by his tap (21 Dec 2026): older entries truly have none, nothing converted.
    change: (db) => {
      db.run("alter table thread_entry add column wake_start text");
      db.run("alter table thread_entry add column wake_sent_at text");
      db.run(
        "create index if not exists thread_entry_by_wake on thread_entry (wake_start) where wake_start is not null"
      );
    },
    id: "thread-entry-wake-start",
    isBefore: (db) =>
      hasTable(db, "thread_entry") &&
      !hasColumn(db, "thread_entry", "wake_start"),
  },
  {
    // Handed work and its record are kept by told ask, not by entry and assignment (#4620; the owner's yes of 22 Dec
    // 2026). Each row keeps its rowid, which subject boundaries compare. A row with no record (handed before results
    // were owed, or its entry deleted), or whose ask a newer row holds, keeps its history under a made-up ask.
    // Never `alter table … rename`: two triggers name the table, and SQLite refuses it by default.
    change: (db) => {
      db.run(`create temp table handed_before as
        select h.rowid as row, h.*, c.value as record, json_extract(c.value, '$.ask') as told from main.handed_work h
          left join main.cursor c on c.name = 'work:' || h.entry_id || ':' || h.assignment_id`);
      db.run("drop table main.handed_work");
      db.run(
        "create table main.handed_work (ask text not null primary key, entry_id integer not null, assignment_id text not null, kind text not null, handed_at text not null, ended_at text)"
      );
      db.run("create index handed_work_by_entry on handed_work (entry_id)");
      db.run(
        "create index handed_work_by_kind on handed_work (kind, handed_at)"
      );
      db.run(
        "create index handed_work_by_assignment on handed_work (assignment_id, handed_at)"
      );
      db.run(`insert into main.handed_work (rowid, ask, entry_id, assignment_id, kind, handed_at, ended_at)
        select row, case when told is not null and row = (select max(o.row) from handed_before o where o.told = b.told)
          then told else 'before:' || entry_id || ':' || assignment_id end, entry_id, assignment_id, kind, handed_at, ended_at from handed_before b`);
      db.run(
        "delete from main.cursor where name >= 'work:' and name < 'work;'"
      );
      db.run(`insert into main.cursor (name, value) select 'work:' || h.entry_id || ':' || h.ask, b.record
        from main.handed_work h join handed_before b on b.row = h.rowid and b.told = h.ask`);
      db.run("drop table temp.handed_before");
    },
    id: "handed-work-per-ask",
    isBefore: (db) => !hasColumn(db, "handed_work", "ask"),
  },
  {
    // Life's first message has a kind of its own. No entry before it is one, so every older row keeps null.
    change: (db) => {
      db.run("alter table thread_entry add column kind text");
      db.run(
        "create index if not exists thread_entry_by_kind on thread_entry (kind, asked_at) where kind is not null"
      );
    },
    id: "thread-entry-kind",
    isBefore: (db) =>
      hasTable(db, "thread_entry") && !hasColumn(db, "thread_entry", "kind"),
  },
  {
    // Past turns keep the model they ran on.
    change: (db) => {
      for (const [table, runtime, model] of MODEL_COLUMNS) {
        db.run(
          `update ${table} set ${model} = '${PI_FLASH}' where ${isRetiredModel(runtime, model)}`
        );
      }
    },
    id: "retired-openrouter-models",
    isBefore: (db) =>
      MODEL_COLUMNS.some(
        ([table, runtime, model]) =>
          db
            .query(
              `select 1 from ${table} where ${isRetiredModel(runtime, model)} limit 1`
            )
            .get() !== null
      ),
  },
  {
    // An answer holding a retired block (`table`, `document`, `timeline`) keeps saying it, as Markdown.
    change: (db) => {
      for (const { answer, id } of answersWithRetiredBlocks(db)) {
        db.run("update thread_entry set answer = ? where id = ?", [answer, id]);
      }
    },
    id: "retired-answer-blocks",
    isBefore: (db) => answersWithRetiredBlocks(db).length > 0,
  },
  {
    change: (db) => {
      db.run(`create table reminder (
        id text primary key,
        said text not null,
        title text not null,
        line text,
        schedule text not null,
        zone text,
        again_minutes integer,
        stale_minutes integer,
        state text not null,
        revision integer not null,
        last text not null,
        again_at text,
        entry_id integer,
        asked_entry integer,
        ring integer not null default 0,
        since_ring integer not null default 0,
        due_at text,
        answered text,
        created_at text not null,
        ended_at text,
        deleted_at text
      )`);
    },
    id: "reminder",
    isBefore: (db) => !hasTable(db, "reminder"),
  },
  {
    change: (db) => {
      db.run("alter table reminder add column answered_at text");
      db.run("alter table reminder add column before text");
    },
    id: "reminder-undo",
    isBefore: (db) =>
      columnsOf(db).get("reminder")?.includes("before") !== true,
  },
  {
    change: (db) => {
      db.run("alter table reminder add column alarm integer");
    },
    id: "reminder-alarm",
    isBefore: (db) =>
      columnsOf(db).get("reminder")?.split(",").includes("alarm") !== true,
  },
  {
    change: (db) => {
      db.run("alter table assignment add column reminder_id text");
    },
    id: "assignment-reminder",
    isBefore: (db) =>
      columnsOf(db).get("assignment")?.split(",").includes("reminder_id") !==
      true,
  },
  {
    // Read-only sessions keep an immutable `is_reads` marker so same-assignment `reads` reuse never lets a `reads`
    // session be mistaken for a full one across restarts or runtime switches (the owner's yes of 24 Dec 2026).
    change: (db) => {
      db.run(
        "alter table session add column is_reads integer not null default 0"
      );
      db.run(
        "update session set is_reads = 1 where why_ended = 'reads' or ref like 'life-reads-%'"
      );
    },
    id: "session-is-reads",
    isBefore: (db) =>
      hasTable(db, "session") && !hasColumn(db, "session", "is_reads"),
  },
  {
    // Answers holding blocks retired on 25 Dec 2026 (`phrase`, `which_person`, `settings.offer`) keep saying the same
    // words as Markdown (and `settings` keeps its `keys`).
    change: (db) => {
      for (const { answer, id } of answersWithRetiredBlocks(db)) {
        db.run("update thread_entry set answer = ? where id = ?", [answer, id]);
      }
    },
    id: "retired-phrase-and-which-person",
    isBefore: (db) => answersWithRetiredBlocks(db).length > 0,
  },
  {
    // Answers holding `life:settings` blocks naming retired `voice.listensToCalls` (nuked 28 Dec 2026) drop that key
    // while keeping remaining keys or falling back to plain text.
    change: (db) => {
      for (const { answer, id } of answersWithRetiredBlocks(db)) {
        db.run("update thread_entry set answer = ? where id = ?", [answer, id]);
      }
    },
    id: "retired-call-recording-setting-block",
    isBefore: (db) => answersWithRetiredBlocks(db).length > 0,
  },
  {
    // Answers showing the retired `mail` setting show the one that took its place (28 Dec 2026).
    change: (db) => {
      for (const { answer, id } of answersWithRetiredBlocks(db)) {
        db.run("update thread_entry set answer = ? where id = ?", [answer, id]);
      }
    },
    id: "renamed-mail-setting-block",
    isBefore: (db) => answersWithRetiredBlocks(db).length > 0,
  },
  {
    change: (db) => {
      db.run("alter table reminder add column sound text");
    },
    id: "reminder-sound",
    isBefore: (db) =>
      hasTable(db, "reminder") && !hasColumn(db, "reminder", "sound"),
  },
  {
    // A project's lasting owner (`agent.project`, unique among active agents; nullable, set only on owner start).
    change: (db) => {
      db.run("alter table agent add column project text");
      db.run(
        "create unique index if not exists one_agent_per_project on agent (project) where project is not null and status = 'active'"
      );
    },
    id: "agent-project",
    isBefore: (db) =>
      hasTable(db, "agent") && !hasColumn(db, "agent", "project"),
  },
];

const MIN_STORE_VERSION = 1;

/**
 * Runs one versioned `StoreStep` inside a single `writing` transaction and stamps `version`.
 */
export const applyStoreStep = (
  db: Database,
  step: StoreStep,
  version: number,
  options: { readonly isNeeded: boolean } | { readonly isRequired: true }
): void => {
  if (!Number.isInteger(version) || version < MIN_STORE_VERSION) {
    throw new Error(`store step ${step.id}: invalid target version ${version}`);
  }
  try {
    writing(db, (): void => {
      const isNeeded =
        "isNeeded" in options ? options.isNeeded : step.isBefore(db);
      if ("isRequired" in options && !isNeeded) {
        throw new Error(`unexpected store state for version ${version}`);
      }
      if (isNeeded) {
        step.change(db);
      }
      db.run(`pragma user_version = ${version}`);
    });
  } catch (error: unknown) {
    throw new Error(`store step ${step.id}: ${errorOf(error).error}`, {
      cause: error,
    });
  }
};

/**
 * Brings the store at `path` forward through any pending `steps` above its current version.
 * Never mutates an unconverted pre-epoch store (`done < baseVersion`) automatically.
 */
export function runStoreSteps(
  path = AGENT_SERVICE_STORE,
  state = LIFE_STATE_DIR,
  steps = STORE_STEPS,
  baseVersion = STORE_VERSION - steps.length
) {
  if (steps.length === 0 || !existsSync(path) || isAppState(state)) {
    return;
  }
  const db = openWritable(path, 5000, { strict: true });
  try {
    const done = storeVersionOf(db);
    if (done < baseVersion) {
      return;
    }
    const offset = done - baseVersion;
    for (const [i, step] of steps.slice(offset).entries()) {
      const n = done + i + 1;
      const isNeeded = step.isBefore(db);
      if (isNeeded) {
        backUpDb(path, `agent-service-before-${step.id}-`);
      }
      applyStoreStep(db, step, n, { isNeeded });
      log("agent-service.store_step", {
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

/**
 * Explicit migration-only entry point for `agent-service.sqlite` (invoked by `life agent-service migrate` during
 * host startup admission and staged backup restore). Unlike `runStoreSteps`, explicitly refuses unsupported pre-epoch
 * or future store versions and verifies final `openAgentServiceStore()` + `integrity_check` parity before returning.
 */
export function migrateAgentServiceStore(
  path = AGENT_SERVICE_STORE,
  state = LIFE_STATE_DIR,
  options: {
    baseVersion?: number;
    staged?: boolean;
    steps?: readonly StoreStep[];
  } = {}
): { fromVersion: number; migrated: boolean; version: number } {
  const steps = options.steps ?? STORE_STEPS;
  const baseVersion = options.baseVersion ?? STORE_VERSION - steps.length;
  if (!existsSync(path)) {
    return {
      fromVersion: STORE_VERSION,
      migrated: false,
      version: STORE_VERSION,
    };
  }
  // Validate canonical database destination BEFORE opening writable, regardless of --staged or --state flags.
  const isProtectedLiveStore =
    isPathInAppState(path) || (options.staged !== true && isAppState(state));
  const inspect = openReadOnly(path);
  let fromVersion: number;
  try {
    fromVersion = storeVersionOf(inspect);
  } finally {
    inspect.close();
  }
  if (isProtectedLiveStore) {
    if (fromVersion !== STORE_VERSION) {
      throw new Error(
        `agent-service store is at v${fromVersion}: only Life.app converts its own state`
      );
    }
    return { fromVersion, migrated: false, version: STORE_VERSION };
  }
  if (fromVersion < baseVersion) {
    throw new Error(
      `${options.staged === true ? "Unsupported restored service store: " : ""}Unsupported agent-service store version ${fromVersion} (minimum supported: ${baseVersion})`
    );
  }
  if (fromVersion > STORE_VERSION) {
    throw new Error(
      `${options.staged === true ? "Unsupported restored service store: " : ""}Newer agent-service store version ${fromVersion} (this Life supports ${STORE_VERSION})`
    );
  }
  if (fromVersion < STORE_VERSION) {
    runStoreSteps(
      path,
      options.staged === true ? "" : state,
      steps,
      baseVersion
    );
  }
  // Explicitly verify final schema + integrity parity via the real production opener.
  let verified: Database;
  try {
    verified = openAgentServiceStore(path);
  } catch (error: unknown) {
    if (options.staged === true) {
      throw new Error(
        `Unsupported restored service store: ${errorOf(error).error}`,
        { cause: error }
      );
    }
    throw error;
  }
  try {
    const integrity = verified
      .query("pragma integrity_check")
      .values()
      .flat()
      .join(",");
    if (integrity !== "ok") {
      throw new Error(
        `agent-service store integrity check failed: ${integrity}`
      );
    }
    if (options.staged === true) {
      // Checkpoint and leave staged restore DBs in rollback-journal mode so no -wal/-shm side files remain.
      checkpointToRollbackJournal(verified);
    }
  } finally {
    verified.close();
  }
  if (options.staged === true) {
    rmSync(`${path}-wal`, { force: true });
    rmSync(`${path}-shm`, { force: true });
  }
  return {
    fromVersion,
    migrated: fromVersion !== STORE_VERSION,
    version: STORE_VERSION,
  };
}
