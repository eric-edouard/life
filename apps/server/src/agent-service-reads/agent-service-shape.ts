import { Database } from "bun:sqlite";

import { SCHEMA } from "./agent-service-schema";

// The agent service store's shape: its version (`pragma user_version`) and its columns, derived from `SCHEMA`. A store
// holding a table of `SCHEMA` with other columns or below `STORE_VERSION` is of an old shape and refused by
// `openAgentServiceStore` and readers (`NOT_MIGRATED`) until explicitly converted. A table `SCHEMA` no longer names is ignored.

/** The store's current schema epoch version. */
export const STORE_VERSION = 20;

/** The store's `pragma user_version`: 0 for one never stamped. */
export const storeVersionOf = (db: Database): number =>
  Number(db.query<[number], []>("pragma user_version").values()[0]?.[0] ?? 0);

/** Whether the store has `table`. */
export const hasTable = (db: Database, table: string) =>
  db
    .query("select 1 from sqlite_master where type = 'table' and name = ?")
    .get(table) !== null;

/** Each table's columns at `db`, sorted and joined: one query. */
export function columnsOf(db: Database) {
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

const RETIRED_TABLES = [
  "matter_work",
  "request_owner",
  "t3_thread",
  "life_work_handoff",
  "life_work_follow",
] as const;

/**
 * Whether the store at `db` is of an old shape: a table of `SCHEMA` it has with other columns, or, for `openAgentServiceStore`
 * (`isMissingOld`), lacks a required table or still holds a retired v7 table; the readers guard a missing table themselves (`hasTable`).
 */
export const isOldShape = (db: Database, isMissingOld = false) => {
  const columns = columnsOf(db);
  if (isMissingOld && RETIRED_TABLES.some((t) => columns.has(t))) {
    return true;
  }
  return [...schemaColumnsNow()].some(([table, c]) =>
    columns.has(table) ? columns.get(table) !== c : isMissingOld
  );
};

/** Why a store of the old shape is not read: an explicit store conversion or step has not run on it. */
export const NOT_MIGRATED =
  "not migrated: the agent service helper's store step has not run on it (its log says why)";
