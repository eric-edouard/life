import type { Database } from "bun:sqlite";

import { z } from "zod";

import { directoryPartiesOf } from "../identity/read-truth";
import type { People } from "../people/read-people";
import { IN, idsOf } from "../store/projection";
import { UNKNOWN } from "../units/units";

// What `reindex` re-projects: the ids every sync left in `index_dirty` (a reader's sync too), what his corrections and
// answers name, and the rows of each person whose directory entry changed (`person_digests`). Never whole tables.

/** Past this many changed people in one pass (a bulk directory import), `reindex` re-projects everything. */
// ponytail: a fixed ceiling; each changed person costs a few indexed seeks and two FTS matches, so past it one full pass
// is cheaper. Measure and move it if a directory import ever lands near it.
export const MAX_DIRTY_PEOPLE = 200;

/** What the projection reads of a person: their names, handles, what they fold into, and his word on their handles. */
interface PersonEntry {
  digest: string;
  handles: string[];
  names: string[];
}

/** Each person's (and each lid's) entry as the projection reads it, digested. */
export function personEntriesOf(
  people: Pick<People, "canon" | "corrections" | "outsideDirectory" | "truth">,
  lids: ReadonlyMap<string, string>
) {
  const said = Map.groupBy(
    people.corrections.flatMap((c) =>
      c.kind === "this-is" || c.kind === "not-this-person" ? [c] : []
    ),
    (c) => c.person
  );
  const organizations = new Set(
    people.truth.organizations.map((o) => `person:${o.id}`)
  );
  const entries = new Map<string, PersonEntry>();
  const add = (ref: string, names: string[], handles: string[]) => {
    const words = (said.get(ref) ?? []).map(
      (c): [string, string, string | null] => [
        c.kind,
        c.nameOrHandle,
        "inConversation" in c ? (c.inConversation ?? null) : null,
      ]
    );
    const all = [...handles, ...words.map((w) => w[1])];
    entries.set(ref, {
      digest: Bun.hash(
        JSON.stringify([
          people.canon(ref),
          organizations.has(ref),
          names,
          handles,
          words,
        ])
      ).toString(36),
      handles: all,
      names,
    });
  };
  for (const p of directoryPartiesOf(people.truth)) {
    add(
      `person:${p.id}`,
      [p.name, ...p.aliases],
      Object.values(p.handles).flat()
    );
  }
  for (const p of people.outsideDirectory) {
    add(`person:${p.id}`, [p.name], p.namesAndHandles);
  }
  for (const [lid, phone] of lids) {
    entries.set(`lid:${lid}`, {
      digest: phone,
      handles: [lid, phone],
      names: [],
    });
  }
  return entries;
}

/** The people whose entry changed since the store last saw them (added, removed or edited), old and new words together. */
export function changedPeopleOf(
  db: Database,
  now: ReadonlyMap<string, PersonEntry>
) {
  const before = new Map(
    db
      .query<{ digest: string; names: string; person: string }, []>(
        "select person, digest, names from person_digests"
      )
      .all()
      .map((r) => [r.person, r])
  );
  const changed = new Map<string, { handles: string[]; names: string[] }>();
  for (const ref of new Set([...before.keys(), ...now.keys()])) {
    const was = before.get(ref);
    const is = now.get(ref);
    if (was?.digest === is?.digest) {
      continue;
    }
    const prior = was
      ? z
          .object({
            handles: z.array(z.string()),
            names: z.array(z.string()),
          })
          .parse(JSON.parse(was.names))
      : { handles: [], names: [] };
    changed.set(ref, {
      handles: [...prior.handles, ...(is?.handles ?? [])],
      names: [...prior.names, ...(is?.names ?? [])],
    });
  }
  return changed;
}

/** Stores the changed people's entries (a removed one deleted), in the caller's transaction. */
export function writePersonEntries(
  db: Database,
  now: ReadonlyMap<string, PersonEntry>,
  changed: Iterable<string>
) {
  const put = db.query(
    "insert or replace into person_digests values (?, ?, ?)"
  );
  const drop = db.query("delete from person_digests where person = ?");
  for (const ref of changed) {
    const e = now.get(ref);
    if (e) {
      put.run(
        ref,
        e.digest,
        JSON.stringify({ handles: e.handles, names: e.names })
      );
    } else {
      drop.run(ref);
    }
  }
}

/** Every word of `names` quoted, so FTS5 reads each name as a phrase, never as its query syntax. */
const ftsOf = (names: Iterable<string>) =>
  [...new Set(names)]
    .filter((n) => n.trim())
    .map((n) => `"${n.replaceAll('"', '""')}"`)
    .join(" OR ");

/** The rows a changed person's projection may differ in: theirs by ref, by a handle or name as written, or naming them. */
function rowsOfPeople(
  db: Database,
  changed: ReadonlyMap<string, { handles: string[]; names: string[] }>
) {
  const keys = JSON.stringify([
    ...[...changed].flatMap(([ref, w]) => [
      ref,
      ...[...w.handles, ...w.names].map((x) => `${UNKNOWN}${x}`),
    ]),
  ]);
  const fts = ftsOf([...changed.values()].flatMap((w) => w.names));
  const matching = (table: string) =>
    fts ? idsOf(db, `select id from ${table} where ${table} match ?`, fts) : [];
  /** `table`'s `id` where its `col` names a changed person. */
  const naming = (table: string, id: string, col: string) =>
    idsOf(db, `select ${id} as id from ${table} where ${col} ${IN}`, keys);
  return {
    episodes: [
      ...naming("episode_people", "episode", "person"),
      ...naming("episode_people_raw", "episode", "person"),
    ],
    observations: [
      ...naming("observation_subjects", "observation", "subject"),
      ...naming("observations", "id", "speaker"),
      ...naming("obs_subjects_raw", "obs_id", "subject"),
      ...matching("search"),
    ],
    units: [
      ...naming("unit_people", "unit", "person"),
      ...naming("unit_people_raw", "unit", "person"),
      ...matching("unit_search"),
    ],
  };
}

/** What one pass re-projects: units (their rows), episodes and observations, by id, and the last `index_dirty` row read. */
export interface DirtySet {
  episodes: Set<string>;
  lastSeq: number;
  observations: Set<string>;
  units: Set<string>;
}

/**
 * The dirty set now: `index_dirty`'s ids (a ref his corrections or answers name read as the unit, episode or observation
 * it is, an observation's source message, or a unit's episodes), `extra`'s, the changed people's rows; every unit's
 * observations come with it, and each observation a dirty one may retire (`supersession_lines.by_id`).
 */
export function dirtySetOf(
  db: Database,
  extra: { observations: Iterable<string>; units: Iterable<string> },
  changedPeople: ReadonlyMap<string, { handles: string[]; names: string[] }>
): DirtySet {
  const rows = db
    .query<{ id: string; kind: string; seq: number }, []>(
      "select seq, kind, id from index_dirty"
    )
    .all();
  const of = (kind: string) =>
    rows.flatMap((r) => (r.kind === kind ? [r.id] : []));
  const refs = JSON.stringify([...new Set(of("ref"))]);
  const people =
    changedPeople.size > 0 ? rowsOfPeople(db, changedPeople) : undefined;
  const units = new Set([
    ...of("unit"),
    ...extra.units,
    ...idsOf(db, `select id from unit_lines where id ${IN}`, refs),
    ...(people?.units ?? []),
  ]);
  const unitsJson = JSON.stringify([
    ...new Set([...units, ...of("unit-observations")]),
  ]);
  const episodes = new Set([
    ...of("episode"),
    ...idsOf(db, `select distinct id from episode_lines where id ${IN}`, refs),
    ...[refs, unitsJson].flatMap((json) =>
      idsOf(
        db,
        `select episode as id from episode_units where unit ${IN}`,
        json
      )
    ),
    ...(people?.episodes ?? []),
  ]);
  const seeds = new Set([
    ...of("observation"),
    ...extra.observations,
    ...idsOf(db, `select id from observation_lines where id ${IN}`, refs),
    ...idsOf(
      db,
      `select id from observation_lines where source_ref ${IN}`,
      refs
    ),
    ...idsOf(
      db,
      `select id from observation_lines where unit ${IN}`,
      unitsJson
    ),
    ...(people?.observations ?? []),
  ]);
  const observations = new Set([
    ...seeds,
    ...idsOf(
      db,
      `select obs_id as id from supersession_lines where by_id ${IN}`,
      JSON.stringify([...seeds])
    ),
  ]);
  return {
    episodes,
    lastSeq: rows.reduce((n, r) => Math.max(n, r.seq), 0),
    observations,
    units,
  };
}

/** Every id the raw tables hold: the full pass's set. */
export function wholeSetOf(db: Database): DirtySet {
  const all = (sql: string) => new Set(idsOf(db, sql));
  return {
    episodes: all("select distinct id from episode_lines"),
    lastSeq:
      db
        .query<{ n: number }, []>(
          "select coalesce(max(seq), 0) as n from index_dirty"
        )
        .get()?.n ?? 0,
    observations: all("select id from observation_lines"),
    units: all("select id from unit_lines"),
  };
}
