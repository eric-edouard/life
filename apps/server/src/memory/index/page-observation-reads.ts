import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { Extracted } from "../../records/extracted";
import { Observation } from "../../records/observation";
import { Supersession } from "../../records/supersession";
import { KEEP_AT, Unit } from "../../records/unit";
import {
  EXTRACTED,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNITS,
} from "../store/memory-paths";
import {
  advanceCursor,
  advanceFolder,
  IN,
  peekFile,
  peekFolder,
  readProjectionStamp,
  writeProjectionStamp,
} from "../store/projection";
import type { PeopleReads } from "./memory-reads";
import { readHydratedObservations, readObservationRows } from "./memory-reads";
import { INDEX_PATH, withMemoryStore } from "./memory-store";

const cursorName = (path: string): string => join("page-observations", path);
const STAMP = "page_observations_stamp";

interface PageQuery {
  ids: readonly string[];
  rebuild?: boolean;
  recentFrom: string;
  stamp: string;
}
interface PageChanges {
  extracted: ReturnType<typeof peekFile<Extracted>>;
  obs: ReturnType<typeof peekFolder<Observation>>;
  supersessions: ReturnType<typeof peekFile<Supersession>>;
  units: ReturnType<typeof peekFolder<Unit>>;
}
const pageChangesOf = (db: Database): PageChanges => ({
  extracted: peekFile(db, EXTRACTED, Extracted, cursorName(EXTRACTED)),
  obs: peekFolder(db, OBSERVATIONS, Observation, cursorName(OBSERVATIONS)),
  supersessions: peekFile(
    db,
    SUPERSESSIONS,
    Supersession,
    cursorName(SUPERSESSIONS)
  ),
  units: peekFolder(db, UNITS, Unit, cursorName(UNITS)),
});

const isReset = (db: Database, changes: PageChanges): boolean => {
  const hasCursor = (path: string): boolean =>
    db.query("select 1 from projection_cursors where path = ?").get(path) !==
    null;
  return (
    changes.obs.removed.length > 0 ||
    changes.obs.changed.some(
      (f) => f.reset && hasCursor(join(cursorName(OBSERVATIONS), f.name))
    ) ||
    (changes.extracted.reset && hasCursor(cursorName(EXTRACTED))) ||
    (changes.supersessions.reset && hasCursor(cursorName(SUPERSESSIONS)))
  );
};

const pageRowsOf = (
  db: Database,
  query: PageQuery,
  changes: PageChanges
): ReturnType<typeof readObservationRows> => {
  if (
    query.rebuild === true ||
    readProjectionStamp(db, STAMP) !== query.stamp ||
    isReset(db, changes)
  ) {
    return readObservationRows(db, "importance >= ?", KEEP_AT);
  }
  const ids = [
    ...query.ids,
    ...changes.supersessions.rows.flatMap((s) => [s.observation, s.by]),
  ];
  const changedUnits = [
    ...changes.obs.changed.flatMap((f) => f.rows.map((o) => o.unit)),
    ...changes.extracted.rows.map((r) => r.unit),
  ];
  const days = [
    ...changes.units.changed.map((f) => f.name),
    ...changes.units.removed,
  ].map((name) => name.replace(".jsonl", ""));
  // Reverse supersession closure: a changed replacement can restore or retire a much older fact.
  // All kept siblings of reached units preserve the per-unit speaker fold.
  return readObservationRows(
    db,
    `importance >= ? and unit in (
    with recursive reached(id) as (
      select id from observation_lines where id ${IN} or unit ${IN} or date ${IN} or date >= ?
      union select s.obs_id from supersession_lines s join reached r on s.by_id = r.id
    ) select distinct o.unit from observation_lines o join reached r on o.id = r.id
  )`,
    KEEP_AT,
    JSON.stringify(ids),
    JSON.stringify(changedUnits),
    JSON.stringify(days),
    query.recentFrom
  );
};

const advancePageChanges = (
  indexPath: string,
  dbId: string | undefined,
  changes: PageChanges,
  stamp: string
): void => {
  withMemoryStore((store) => {
    if (readProjectionStamp(store, "db_id") !== dbId) {
      return;
    }
    store
      .transaction(() => {
        advanceFolder(store, cursorName(OBSERVATIONS), changes.obs);
        advanceFolder(store, cursorName(UNITS), changes.units);
        advanceCursor(
          store,
          EXTRACTED,
          changes.extracted.cursor,
          cursorName(EXTRACTED)
        );
        advanceCursor(
          store,
          SUPERSESSIONS,
          changes.supersessions.cursor,
          cursorName(SUPERSESSIONS)
        );
        writeProjectionStamp(store, STAMP, stamp);
      })
      .immediate();
  }, indexPath);
};

/** The pages' own cursor, independent of reindex: current cites, recent facts and units affected since the last successful pass.
 * A changed directory or reset of an observation/status log may refile any old fact, so it starts a full pass.
 */
const readPageObservations = async <S extends Observation>(
  people: PeopleReads<S>,
  query: PageQuery,
  indexPath = INDEX_PATH
): Promise<
  Awaited<ReturnType<typeof readHydratedObservations<S>>> & {
    advance: (stamp: string) => void;
  }
> => {
  let advance: (stamp: string) => void = () => undefined;
  const read = await readHydratedObservations(
    people,
    indexPath,
    (db, collect) => {
      const changes = pageChangesOf(db);
      const dbId = readProjectionStamp(db, "db_id");
      collect(pageRowsOf(db, query, changes));
      advance = (stamp: string): void =>
        advancePageChanges(indexPath, dbId, changes, stamp);
    }
  );
  return { ...read, advance };
};

export { readPageObservations };
