import type { Database } from "bun:sqlite";

import type { Episode } from "../../records/episode";
import { deletionsNow } from "../corrections/corrections";
import { isDeleted } from "../corrections/deletions";
import { isSourceHidden } from "../corrections/hidden-sources";
import { who as named } from "../people/who";
import { localTime } from "../time/zone-store";

// The one reader of `life_named_turns` (docs/glossary.md, "named by Life"): names looked up where someone reads. A read
// gets them only when its door asks here; `scripts/gates/imports.test.ts` lists the doors.

export interface LifeName {
  person: string;
  byLife: boolean;
}

export type LifeNames = ReadonlyMap<string, LifeName[]>;

interface Row {
  at: string;
  byLife: number;
  person: string;
  ref: string;
  unit: string;
}

/** The rows whose `column` is one of `values`, but those he hid or deleted. */
function rows(
  db: Database,
  column: "person" | "ref" | "unit",
  values: readonly string[]
): Row[] {
  if (values.length === 0 || isSourceHidden("voice")) {
    return [];
  }
  const deleted = deletionsNow();
  return db
    .query<Row, [string]>(
      `select ref, at, unit, person, by_life as byLife from life_named_turns
        where ${column} in (select value from json_each(?))`
    )
    .all(JSON.stringify(values))
    .filter(
      (r) =>
        !isDeleted(
          { channel: "voice", id: r.ref, ref: r.ref, unit: r.unit },
          deleted
        )
    );
}

/** Each person once; a name of theirs that is not Life's reading wins. */
function add(map: Map<string, LifeName[]>, id: string, r: Row) {
  const names = map.get(id) ?? [];
  const had = names.find((n) => n.person === r.person);
  if (had) {
    had.byLife &&= r.byLife === 1;
  } else {
    names.push({ byLife: r.byLife === 1, person: r.person });
  }
  map.set(id, names);
}

export function lifeNamesOfTurns(
  db: Database,
  refs: readonly string[]
): LifeNames {
  const out = new Map<string, LifeName[]>();
  for (const r of rows(db, "ref", refs)) {
    add(out, r.ref, r);
  }
  return out;
}

export function lifeNamesOfUnits(
  db: Database,
  units: readonly string[]
): LifeNames {
  const out = new Map<string, LifeName[]>();
  for (const r of rows(db, "unit", units)) {
    add(out, r.unit, r);
  }
  return out;
}

/** An episode's: its units' turns, only those between its start and end when it has both. */
export function lifeNamesOfEpisodes(
  db: Database,
  episodes: readonly Episode[]
): LifeNames {
  const found = rows(db, "unit", [
    ...new Set(episodes.flatMap((m) => m.units)),
  ]);
  const out = new Map<string, LifeName[]>();
  for (const m of episodes) {
    const { end, start } = m;
    // A date without a time bounds nothing.
    const timed = (start?.length ?? 0) > 10 && (end?.length ?? 0) > 10;
    for (const r of found) {
      const at = localTime(r.at);
      if (
        m.units.includes(r.unit) &&
        !(timed && (at < (start ?? "") || at > (end ?? "")))
      ) {
        add(out, m.id, r);
      }
    }
  }
  return out;
}

const idsOf = (db: Database, sql: string, person: string) =>
  db
    .query<{ id: string }, [string]>(sql)
    .all(person)
    .map((r) => r.id);

/** The units and episodes a person is in by Life's names alone: those the stored people don't already hold. */
export function namedByLife(db: Database, person: string) {
  const held = new Set(
    idsOf(db, "select unit as id from unit_people where person = ?", person)
  );
  const found = rows(db, "person", [person]);
  const units = [...new Set(found.map((r) => r.unit))].filter(
    (u) => !held.has(u)
  );
  const heldEpisodes = new Set(
    idsOf(
      db,
      "select episode as id from episode_people_raw where person = ?",
      person
    )
  );
  const episodes = db
    .query<{ id: string }, [string]>(
      "select distinct episode as id from episode_units where unit in (select value from json_each(?))"
    )
    .all(JSON.stringify(units))
    .map((r) => r.id)
    .filter((id) => !heldEpisodes.has(id));
  return { episodes, turns: found.map((r) => r.ref), units };
}

export const lifeNameWords = ({ byLife, person }: LifeName) =>
  `${named({ speaker: person })}${byLife ? " (named by Life)" : ""}`;
