import type { Database } from "bun:sqlite";

import type { Episode } from "../../records/episode";
import { deletionsNow } from "../corrections/corrections";
import { isDeleted } from "../corrections/deletions";
import { isSourceHidden } from "../corrections/hidden-sources";
import { OWNER } from "../identity/read-truth";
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

/** Who a unit's or an episode's stored people already hold, and the owner: never added to its line. */
function heldBy(
  db: Database,
  table: "episode_people_raw" | "unit_people",
  ids: readonly string[]
) {
  const column = table === "unit_people" ? "unit" : "episode";
  return new Set(
    db
      .query<{ id: string; person: string }, [string]>(
        `select ${column} as id, person from ${table} where ${column} in (select value from json_each(?))`
      )
      .all(JSON.stringify(ids))
      .map((r) => `${r.id} ${r.person}`)
  );
}

const isAdded = (held: ReadonlySet<string>, id: string, r: Row) =>
  r.byLife === 1 && r.person !== OWNER && !held.has(`${id} ${r.person}`);

export function lifeNamesOfUnits(
  db: Database,
  units: readonly string[]
): LifeNames {
  const held = heldBy(db, "unit_people", units);
  const out = new Map<string, LifeName[]>();
  for (const r of rows(db, "unit", units)) {
    if (isAdded(held, r.unit, r)) {
      add(out, r.unit, r);
    }
  }
  return out;
}

/** An episode's: its units' turns, only those between its start and end when it has both. */
export function lifeNamesOfEpisodes(
  db: Database,
  episodes: readonly Episode[]
): LifeNames {
  const units = [...new Set(episodes.flatMap((m) => m.units))];
  const byUnit = Map.groupBy(
    rows(db, "unit", units).map((r) => ({ ...r, local: localTime(r.at) })),
    (r) => r.unit
  );
  const held = heldBy(
    db,
    "episode_people_raw",
    episodes.map((m) => m.id)
  );
  const out = new Map<string, LifeName[]>();
  for (const m of episodes) {
    // A date without a time bounds nothing.
    const start = m.start ?? "";
    const end = m.end ?? "";
    const timed = start.length > 10 && end.length > 10;
    for (const r of m.units.flatMap((u) => byUnit.get(u) ?? [])) {
      const isOutside = timed && (r.local < start || r.local > end);
      if (!isOutside && isAdded(held, m.id, r)) {
        add(out, m.id, r);
      }
    }
  }
  return out;
}

/**
 * Where a person is by Life's names alone: the turns, the units whose stored people don't hold them, and the episodes
 * to check against their own times (`lifeNamesOfEpisodes`).
 */
export function namedByLife(db: Database, person: string) {
  const found = rows(db, "person", [person]).filter((r) => r.byLife === 1);
  const all = [...new Set(found.map((r) => r.unit))];
  const held = heldBy(db, "unit_people", all);
  const episodes = db
    .query<{ id: string }, [string]>(
      "select distinct episode as id from episode_units where unit in (select value from json_each(?))"
    )
    .all(JSON.stringify(all))
    .map((r) => r.id);
  return {
    episodes,
    turns: found.map((r) => r.ref),
    units: all.filter((u) => !held.has(`${u} ${person}`)),
  };
}

export const lifeNameWords = (
  { byLife, person }: LifeName,
  nameOf?: (ref: string) => string
) => `${named({ speaker: person }, nameOf)}${byLife ? " (named by Life)" : ""}`;
