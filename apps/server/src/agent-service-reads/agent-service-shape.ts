import { Database } from "bun:sqlite";
import { SCHEMA } from "./agent-service-schema";

// The agent service store's shape: its version (`pragma user_version`, the number of store steps it has run,
// `agent-service/store/store-step.ts`) and its columns, derived from `SCHEMA`. A store holding a table of `SCHEMA` with other columns
// is of an old shape, which only the agent service helper's store steps change: `openAgentServiceStore` and the readers refuse it, and
// `openAgentServiceStore` a store missing a table of `SCHEMA` or below `STORE_VERSION` too. A table `SCHEMA` no longer names is ignored. The
// `isBefore` probes here place an unstamped store (version 0) among the steps.

/** The store's version: how many store steps made it (`agent-service/store/store-step.ts`'s `STORE_STEPS`). */
export const STORE_VERSION = 5;

/** The store's `pragma user_version`: 0 for one never stamped. */
export const storeVersionOf = (db: Database): number =>
  Number(db.query<[number], []>("pragma user_version").values()[0]?.[0] ?? 0);

/** Whether the store has `table`. */
export const hasTable = (db: Database, table: string) =>
  db
    .query("select 1 from sqlite_master where type = 'table' and name = ?")
    .get(table) !== null;

/**
 * Whether the store is before the desk-anchors step (`agent-service/store/store-step.ts`): a thread entry without `told`, an agent
 * still with a `project` column or the retired `personal` role, an assignment with the unused `plan_done`, or the empty
 * `project_handoff` table still there.
 */
export const isBeforeAgentServiceAnchors = (db: Database) =>
  hasTable(db, "project_handoff") ||
  (hasTable(db, "thread_entry") &&
    db
      .query(
        "select 1 from pragma_table_info('thread_entry') where name = 'told'"
      )
      .get() === null) ||
  (hasTable(db, "assignment") &&
    db
      .query(
        "select 1 from pragma_table_info('assignment') where name = 'plan_done'"
      )
      .get() !== null) ||
  (hasTable(db, "agent") &&
    db
      .query(
        "select 1 from pragma_table_info('agent') where name = 'project' union all select 1 from agent where role = 'personal'"
      )
      .get() !== null);

/**
 * Whether the store is before the ask-told step (`agent-service/store/store-step.ts`): an `event` row still named `ask.spoken`
 * (`event_by_name_received` finds it). Probed only on an unstamped store, by the steps.
 */
export const isBeforeAskTold = (db: Database) =>
  hasTable(db, "event") &&
  db.query("select 1 from event where name = 'ask.spoken' limit 1").get() !==
    null;

/** Each table's columns at `db`, sorted and joined: one query. */
function columnsOf(db: Database) {
  const columns = new Map<string, string[]>();
  for (const { column, table } of db
    .query<{ column: string; table: string }, []>(
      "select m.name as [table], p.name as [column] from sqlite_master m join pragma_table_info(m.name) p where m.type = 'table'"
    )
    .all()) {
    columns.set(table, [...(columns.get(table) ?? []), column]);
  }
  return new Map([...columns].map(([t, c]) => [t, c.sort().join(",")]));
}

let schemaColumns: Map<string, string> | undefined;

/** `SCHEMA`'s columns by table, made once in memory. */
function schemaColumnsNow() {
  if (!schemaColumns) {
    const db = new Database(":memory:");
    db.run(SCHEMA);
    schemaColumns = columnsOf(db);
    db.close();
  }
  return schemaColumns;
}

/**
 * Whether the store at `db` is of an old shape: a table of `SCHEMA` it has with other columns, or, for `openAgentServiceStore`
 * (`isMissingOld`), lacks; the readers guard a missing table themselves (`hasTable`).
 */
export const isOldShape = (db: Database, isMissingOld = false) => {
  const columns = columnsOf(db);
  return [...schemaColumnsNow()].some(([table, c]) =>
    columns.has(table) ? columns.get(table) !== c : isMissingOld
  );
};

/** Why a store of the old shape is not read: the agent service helper's store step has not run on it (its log says why). */
export const NOT_MIGRATED =
  "not migrated: the agent service helper's store step has not run on it (its log says why)";
