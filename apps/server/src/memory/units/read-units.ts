import { join } from "node:path";

import { keptReader } from "../../core/file-read-cache";
import { filesIn } from "../../core/files";
import { rowsOf } from "../../core/jsonl";
import { Imported } from "../../records/imported";
import { Unit } from "../../records/unit";
import { deletionsNow } from "../corrections/corrections";
import { isGone } from "../corrections/deletions";
import { readAppendedLatest, readFolder } from "../store/appended-reads";
import { IMPORTED, UNITS } from "../store/memory-paths";
import { readIndex } from "../store/read-index";

/** A unit he deleted is gone from every read of them (`isGone`): its index row and pages too. */
export const undeleted = (units: Unit[]) => {
  if (!units.length) {
    return units;
  }
  const deleted = deletionsNow();
  return units.filter((u) => !isGone(u.id, deleted));
};

/** Every stored unit of `day` and every day after it, deleted ones included: for the units' own writers, never a reader of them. */
export const readRawUnits = (day: string) => readFolder(UNITS, Unit, day);

/** Every unit in memory/units/ (of `day` and every day after it), oldest first, a deleted one left out. */
export const readUnits = async (day = "") => undeleted(await readRawUnits(day));

/** The stored units of these days, deleted ones included: for the units' own writers, never a reader of them. */
export const readRawUnitDays = (dates: string[]) =>
  dates.flatMap((d) => rowsOf(join(UNITS, `${d}.jsonl`), Unit));

/** The units of these days only, a deleted one left out. */
export const readUnitDays = (dates: string[]) =>
  undeleted(readRawUnitDays(dates));

/** Which of `ids` hold his own words: he wrote or spoke there (`stats.fromMe`). */
export const readUnitsWithHisWords = (ids: readonly string[]) =>
  new Set(
    readUnitsFor([...ids]).flatMap((u) => (u.stats.fromMe > 0 ? [u.id] : []))
  );

/** Stored unit hashes by id from `unit_lines`, read-only without syncing. */
export const readUnitHashesByIds = (
  ids: readonly string[]
): Map<string, string> | null =>
  ids.length === 0
    ? new Map()
    : readIndex(
        (db) =>
          new Map(
            db
              .query<{ hash: string | null; id: string }, [string]>(
                `select id, json_extract(raw_json, '$.hash') as hash
                 from unit_lines
                 where id in (select value from json_each(?))`
              )
              .all(JSON.stringify([...new Set(ids)]))
              .flatMap((r) => (r.hash === null ? [] : [[r.id, r.hash]]))
          )
      );

/** Units named by their references: the index supplies their days, with source dates for units not indexed yet. */
export function readUnitsFor(ids: string[], dates: string[] = []) {
  if (ids.length === 0) {
    return [];
  }
  const wanted = new Set(ids);
  const indexed =
    readIndex((db) =>
      db
        .query<{ date: string }, [string]>(
          "select distinct date from units where id in (select value from json_each(?))"
        )
        .all(JSON.stringify(ids))
        .map((r) => r.date)
    ) ?? [];
  return readUnitDays([...new Set([...indexed, ...dates])]).filter((u) =>
    wanted.has(u.id)
  );
}

/** One scan of the latest seven stored days for ids still missing from the index. */
export const readRecentUnits = async () =>
  readUnitDays((await filesIn(UNITS)).slice(-7).map((n) => n.slice(0, -6)));

/** One unit by id: its indexed day, else the latest seven stored days awaiting an index rebuild. */
export const readUnit = async (id: string) =>
  readUnitsFor([id])[0] ?? (await readRecentUnits()).find((u) => u.id === id);

/** The units an observation can stand on: in memory/units and not dropped by a code rule. */
export const liveUnits = (units: Pick<Unit, "drop" | "id">[]) =>
  new Set(
    units.flatMap((u) =>
      typeof u.drop === "string" && u.drop !== "" ? [] : [u.id]
    )
  );

/** A unit line as liveness reads it: its id and drop alone (the whole schema on every day's file was most of a read). */
const UnitLiveness = Unit.pick({ drop: true, id: true }).strip();

// Bounded by both 16,384 day files (~45 years) and BoundedCache's 64 MB weight cap so multi-year histories don't thrash the default 512 cap.
const LIVE_UNIT_DAYS_CAP = 16_384;
const liveIn = keptReader(
  (path) => [...liveUnits(rowsOf(path, UnitLiveness))],
  LIVE_UNIT_DAYS_CAP
);

/** The live units (`liveUnits`), a day's file read again only once it changed (`keptReader`). */
export const readLiveUnits = async () =>
  new Set((await filesIn(UNITS)).flatMap((n) => liveIn(join(UNITS, n))));

/** The import step's judgments by conversation (`<source>:<id>`, a unit's key): the latest line for each wins. */
export const readJudgments = (): ReadonlyMap<string, Imported> =>
  readAppendedLatest(IMPORTED, Imported, (i) => i.conversation);

/** The imported conversations the import step kept. */
export const readKeptConversations = () =>
  new Set(
    [...readJudgments().values()].flatMap((i) =>
      i.keep ? [i.conversation] : []
    )
  );
