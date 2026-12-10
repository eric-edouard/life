import { join } from "node:path";
import { keptReader } from "../../core/file-read-cache";
import { filesIn } from "../../core/files";
import { rowsOf } from "../../core/jsonl";
import type { Extracted } from "../../records/extracted";
import { Imported } from "../../records/imported";
import { Unit } from "../../records/unit";
import { deletionsNow } from "../corrections/corrections";
import { isGone } from "../corrections/deletions";
import { readAppendedLatest, readFolder } from "../store/appended-reads";
import { IMPORTED, UNITS } from "../store/memory-paths";
import { readIndex } from "../store/read-index";

/** A unit he deleted is gone from every read of them (`isGone`): its index row and pages too. */
const undeleted = (units: Unit[]) =>
  units.filter((u) => !isGone(u.id, deletionsNow()));

/** Every unit in memory/units/ (of `day` and every day after it), oldest first, a deleted one left out. */
export const readUnits = async (day = "") =>
  undeleted(await readFolder(UNITS, Unit, day));

/** The units of these days only, a deleted one left out. */
export const readUnitsOf = (dates: string[]) =>
  undeleted(dates.flatMap((d) => rowsOf(join(UNITS, `${d}.jsonl`), Unit)));

/** Which of `ids` hold his own words: he wrote or spoke there (`stats.fromMe`). */
export const readUnitsWithHisWords = (ids: readonly string[]) =>
  new Set(
    readUnitsFor([...ids]).flatMap((u) => (u.stats.fromMe > 0 ? [u.id] : []))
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
  return readUnitsOf([...new Set([...indexed, ...dates])]).filter((u) =>
    wanted.has(u.id)
  );
}

/** One unit by id: its indexed day, else the latest seven stored days awaiting an index rebuild. */
export const readUnit = async (id: string) =>
  readUnitsFor([id])[0] ??
  readUnitsOf((await filesIn(UNITS)).slice(-7).map((n) => n.slice(0, -6))).find(
    (u) => u.id === id
  );

/** The readings of each unit that stand, the latest last: its last line, and each before it while the later one `continues`. */
export const standingReadings = (ledger: Extracted[]) => {
  const standing = new Map<string, Extracted[]>();
  for (const e of ledger) {
    standing.set(
      e.unit,
      e.continues ? [...(standing.get(e.unit) ?? []), e] : [e]
    );
  }
  return standing;
};

/** A unit's latest reading: the last of its standing ones. */
export const latestReading = (
  standing: Map<string, Extracted[]>,
  unit: string
) => standing.get(unit)?.at(-1);

/** The units an observation can stand on: in memory/units and not dropped by a code rule. */
export const liveUnits = (units: Pick<Unit, "drop" | "id">[]) =>
  new Set(units.flatMap((u) => (u.drop ? [] : [u.id])));

/** A unit line as liveness reads it: its id and drop alone (the whole schema on every day's file was most of a read). */
const UnitLiveness = Unit.pick({ drop: true, id: true }).strip();

const liveIn = keptReader((path) => liveUnits(rowsOf(path, UnitLiveness)));

/** The live units (`liveUnits`), a day's file read again only once it changed (`keptReader`). */
export const readLiveUnits = async () =>
  new Set((await filesIn(UNITS)).flatMap((n) => [...liveIn(join(UNITS, n))]));

/** The import step's judgments by conversation (`<source>:<id>`, a unit's key): the latest line for each wins. */
export const readJudgments = (): ReadonlyMap<string, Imported> =>
  readAppendedLatest(IMPORTED, Imported, (i) => i.conversation);

/** The imported conversations the import step kept. */
export const keptConversations = () =>
  new Set(
    [...readJudgments().values()].flatMap((i) =>
      i.keep ? [i.conversation] : []
    )
  );
