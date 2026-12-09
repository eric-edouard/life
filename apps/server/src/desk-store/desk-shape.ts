import { Database } from "bun:sqlite";
import { SCHEMA } from "./desk-schema";

// The desk store's shape, derived from `SCHEMA`: a store whose table has other columns than `SCHEMA` gives it is of an
// old shape, which only the desk helper's store steps (`desk/store/store-step.ts`) change; `openDesk` and the readers
// refuse it. Only columns are compared: a missing table is made on open, a table `SCHEMA` no longer names is ignored.
// A step that changes no column puts its `isBefore` here and adds it to `isOldShape`.

/** Whether the store has `table`. */
export const hasTable = (db: Database, table: string) =>
  db
    .query("select 1 from sqlite_master where type = 'table' and name = ?")
    .get(table) !== null;

/**
 * Whether the store is before the desk-anchors step (`desk/store/store-step.ts`): a thread entry without `told`, an agent
 * still with a `project` column or the retired `personal` role, an assignment with the unused `plan_done`, or the empty
 * `project_handoff` table still there.
 */
export const isBeforeDeskAnchors = (db: Database) =>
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
 * Whether the store is before the ask-told step (`desk/store/store-step.ts`): an `event` row still named `ask.spoken`.
 * ponytail: a scan of `event` (no index on `name`) on each open; deleted with its step once that has run on his store.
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

/** Whether the store at `db` is of an old shape: a table of `SCHEMA` it has with other columns, or a step that changes no column not yet run. */
export const isOldShape = (db: Database) => {
  const expected = schemaColumnsNow();
  return (
    isBeforeDeskAnchors(db) ||
    isBeforeAskTold(db) ||
    [...columnsOf(db)].some(
      ([table, columns]) =>
        expected.has(table) && expected.get(table) !== columns
    )
  );
};

/** Why a store of the old shape is not read: the desk helper's store step has not run on it (its log says why). */
export const NOT_MIGRATED =
  "not migrated: the desk helper's store step has not run on it (its log says why)";
