import type { Database } from "bun:sqlite";

import { daysBefore } from "../../core/clock";
import type { Correction } from "../../records/correction";
import type { Episode } from "../../records/episode";
import type { Extracted } from "../../records/extracted";
import type { Observation } from "../../records/observation";
import type { Supersession } from "../../records/supersession";
import type { Unit } from "../../records/unit";
import { KEEP_AT } from "../../records/unit";
import { deletionsNow } from "../corrections/corrections";
import { refKeyOf } from "../corrections/deletions";
import type { ObservationStatusInputs } from "../corrections/status-folds";
import {
  episodesNow,
  hiddenIdsOf,
  shownOf,
  standingReadings,
  statusInputsOf,
} from "../corrections/status-folds";
import { OWNER } from "../identity/read-truth";
import { EPISODES, UNITS } from "../store/memory-paths";
import { IN, idsOf, isFolderSyncNeeded, rawRowsOf } from "../store/projection";
import { daysOf, inDays } from "../time/zone-time";
import { unitNow } from "../units/unit-now";
import type { HandleFrom } from "../units/units";
import {
  INDEX_PATH,
  syncEpisodesInDb,
  syncObservationsInDb,
  syncUnitsInDb,
  withMemoryStore,
  withMemoryStoreRead,
} from "./memory-store";

/** What the indexed readers need of the people fold: his corrections and how shown observations read today
 * (`projectObservationsNow`), given by the caller that holds people (`peopleReadsOf`). */
export interface PeopleReads<S extends Observation = Observation> {
  corrections: Correction[];
  project: (shown: Observation[]) => Promise<S[]>;
  refOf: (ref: string, from?: HandleFrom, inConversation?: string) => string;
}

// Required-bound indexed readers over `derived/memory/index.sqlite`. Raw JSONL lines are stored verbatim in SQLite;
// existing JS folds (`episodesNow` with id-closure, `observationStatusOf`, `standingReadings`, `retiredBy`,
// `deletionsOf`) run at read time so narrow results equal whole-log folds filtered.

/** Episodes as they stand (`episodesNow`), by their first day. */
export const episodesInDayOrder = (
  lines: Episode[],
  corrections: Correction[]
) =>
  episodesNow(lines, corrections).toSorted((a, b) =>
    daysOf(a)[0].localeCompare(daysOf(b)[0])
  );

/** Loads every `episode_lines` row for `ids` (id-closure) in `(day, line_no)` order. */
function episodeLinesForIds(db: Database, ids: readonly string[]): Episode[] {
  if (ids.length === 0) {
    return [];
  }
  return rawRowsOf<Episode>(
    db,
    `select raw_json from episode_lines where id ${IN} order by day, line_no`,
    JSON.stringify([...new Set(ids)])
  );
}

/** Single raw episode line by required `id` (even if hidden by a correction, for `deletion-targets.ts`). */
export function readEpisodeLineById(
  id: string,
  indexPath = INDEX_PATH
): Episode | undefined {
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    return rawRowsOf<Episode>(
      db,
      "select raw_json from episode_lines where id = ? order by day, line_no limit 1",
      id
    )[0];
  }, indexPath);
}

const isEpisodesDirty = (db: Database) => isFolderSyncNeeded(db, EPISODES);
const isUnitsDirty = (db: Database) => isFolderSyncNeeded(db, UNITS);

/** Raw stored units by explicit `ids` (including deleted units, for deletion-scope checks); `busyMs === 0` reads read-only, else waits `busyMs` at most (`withMemoryStoreRead`). */
export function readRawUnitsByIds(
  ids: readonly string[],
  indexPath = INDEX_PATH,
  busyMs = 10_000
): Unit[] {
  if (ids.length === 0) {
    return [];
  }
  const unique = [...new Set(ids)];
  return withMemoryStoreRead(
    (db) =>
      rawRowsOf<Unit>(
        db,
        `select raw_json from unit_lines where id ${IN}`,
        JSON.stringify(unique)
      ),
    {
      busyMs,
      isSyncNeeded: isUnitsDirty,
      path: indexPath,
      sync: syncUnitsInDb,
    }
  );
}

/** Episodes by explicit `ids`, id-closed, `episodesNow`; `busyMs === 0` reads read-only, else waits `busyMs` at most (`withMemoryStoreRead`). */
export function readEpisodesByIds(
  ids: readonly string[],
  corrections: Correction[],
  indexPath = INDEX_PATH,
  busyMs = 10_000
): Episode[] {
  if (ids.length === 0) {
    return [];
  }
  return withMemoryStoreRead(
    (db) => episodesInDayOrder(episodeLinesForIds(db, ids), corrections),
    {
      busyMs,
      isSyncNeeded: isEpisodesDirty,
      path: indexPath,
      sync: syncEpisodesInDb,
    }
  );
}

/** Episodes as they stand now overlapping calendar day range `[range.from, range.to]` (required), with full id-closure; falls back to last synced rows on a busy index (`withMemoryStoreRead`). */
export function readEpisodesOverlapping(
  range: { from: string; to: string },
  corrections: Correction[],
  indexPath = INDEX_PATH,
  busyMs = 10_000
): Episode[] {
  return withMemoryStoreRead(
    (db) => {
      const ids = idsOf(
        db,
        "select id from episode_lines where end_day >= ? and start_day <= ?",
        range.from,
        range.to
      );
      // A line overlaps; the episode's latest version may have moved out of the range.
      return episodesInDayOrder(
        episodeLinesForIds(db, ids),
        corrections
      ).filter(inDays(range));
    },
    {
      busyMs,
      isSyncNeeded: isEpisodesDirty,
      path: indexPath,
      sync: syncEpisodesInDb,
    }
  );
}

/** Raw episode lines for `episodes.ts` (days in `[from, to]` plus any `extraIds` referenced by `wrong` corrections), id-closed. */
export function readEpisodeLinesForWindow(
  query: { extraIds?: readonly string[]; from: string; to: string },
  indexPath = INDEX_PATH
): Episode[] {
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    return episodeLinesForIds(db, [
      ...idsOf(
        db,
        "select id from episode_lines where end_day >= ? and start_day <= ?",
        query.from,
        query.to
      ),
      ...idsOf(
        db,
        "select distinct id from episode_lines where day >= ? and day <= ?",
        query.from,
        query.to
      ),
      ...(query.extraIds ?? []),
    ]);
  }, indexPath);
}

/** Raw episode lines touching any unit in `unitIds` plus `extraIds` (for `extract.ts`), id-closed. */
export function readEpisodeLinesForUnits(
  query: { extraIds?: readonly string[]; unitIds: readonly string[] },
  indexPath = INDEX_PATH
): Episode[] {
  if (query.unitIds.length === 0 && (query.extraIds?.length ?? 0) === 0) {
    return [];
  }
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    const byUnit = idsOf(
      db,
      `select distinct episode as id from episode_units where unit ${IN}`,
      JSON.stringify(query.unitIds)
    );
    return episodeLinesForIds(db, [...byUnit, ...(query.extraIds ?? [])]);
  }, indexPath);
}

function collectOwnerEpisodeIds(
  db: Database,
  excluded: ReadonlySet<string>,
  windowDays: number,
  minImportance: number,
  ids: Set<string>
) {
  const ownerRows = db
    .query<{ end_day: string; id: string }, [number]>(
      "select id, end_day from episode_lines where importance >= ? order by end_day desc"
    )
    .all(minImportance);
  const maxOwnerDay = ownerRows.find((r) => !excluded.has(r.id))?.end_day;
  if (!maxOwnerDay) {
    return;
  }
  const since = daysBefore(maxOwnerDay, windowDays);
  for (const id of idsOf(
    db,
    "select distinct id from episode_lines where end_day >= ? and importance >= ?",
    since,
    minImportance
  )) {
    ids.add(id);
  }
}

/** For each person/org ref in `subjects` (including `OWNER`), finds their newest surviving episode day (`>= minImportance`) and returns their `windowDays` window (for `situations.ts`). */
export function readRecentEpisodesForPeople(
  subjects: readonly string[],
  windowDays: number,
  people: Pick<PeopleReads, "corrections" | "refOf">,
  minImportance = 0,
  indexPath = INDEX_PATH
): Episode[] {
  if (subjects.length === 0) {
    return [];
  }
  const wanted = new Set(subjects);
  const excluded = hiddenIdsOf(people.corrections);
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    const ids = new Set<string>();
    if (wanted.has(OWNER)) {
      collectOwnerEpisodeIds(db, excluded, windowDays, minImportance, ids);
    }
    const rawRefs = db
      .query<{ person: string }, [number]>(
        "select distinct person from episode_people_raw where importance >= ?"
      )
      .all(minImportance);
    const byCanon = new Map<string, string[]>();
    const keptRefs = rawRefs
      .map((r) => ({ canon: people.refOf(r.person), person: r.person }))
      .filter(({ canon }) => wanted.has(canon) && canon !== OWNER);
    for (const { canon, person } of keptRefs) {
      const list = byCanon.get(canon) ?? [];
      list.push(person);
      byCanon.set(canon, list);
    }
    const newestFor = db.prepare(
      "select episode, day from episode_people_raw where person in (select value from json_each(?)) and importance >= ? order by day desc"
    );
    const windowFor = db.prepare(
      "select episode from episode_people_raw where person in (select value from json_each(?)) and importance >= ? and day >= ?"
    );
    const windows = [...byCanon.values()]
      .map((raws) => {
        const json = JSON.stringify(raws);
        const latest = (
          newestFor.all(json, minImportance) as {
            day: string;
            episode: string;
          }[]
        ).find((r) => !excluded.has(r.episode));
        return latest ? { json, latest } : undefined;
      })
      .filter((w): w is NonNullable<typeof w> => w !== undefined);
    for (const { json, latest } of windows) {
      const since = daysBefore(latest.day, windowDays);
      for (const r of windowFor.all(json, minImportance, since) as {
        episode: string;
      }[]) {
        ids.add(r.episode);
      }
    }
    return episodesInDayOrder(
      episodeLinesForIds(db, [...ids]),
      people.corrections
    );
  }, indexPath);
}

/**
 * Hydrates a selected set of raw `Observation[]` with exact `ObservationStatusInputs` and canonicalized people refs
 * (exact parity with `observationsNow(people)` filtered to those observations, including transitive supersession chains).
 */
export function hydrateObservationsInDb(
  db: Database,
  rawRows: Observation[],
  people: Pick<PeopleReads, "corrections">
): {
  all: Observation[];
  byUnit: Map<string, string>;
  shown: Observation[];
  statusInputs: ObservationStatusInputs;
} {
  const { corrections } = people;
  if (rawRows.length === 0) {
    return {
      all: [],
      byUnit: new Map(),
      shown: [],
      statusInputs: statusInputsOf({
        corrections,
        extracted: [],
        live: new Set(),
        origins: [],
        supersessions: [],
      }),
    };
  }
  const unitSet = new Set(rawRows.map((o) => o.unit));
  const obsSet = new Set(rawRows.map((o) => o.id));
  // Expand supersession chains: any supersession targeting our observations needs the `by` observation's unit/status
  // to check whether `by` is current (`retiredBy`).
  const supRows: Supersession[] = [];
  const seenSup = new Set<number>();
  let frontier = [...obsSet];
  const supByObs = db.prepare(
    "select seq, obs_id, by_id, raw_json from supersession_lines where obs_id in (select value from json_each(?))"
  );
  const obsById = db.prepare(
    "select id, unit, raw_json from observation_lines where id in (select value from json_each(?))"
  );
  const extraObs: Observation[] = [];
  for (let depth = 0; depth < 8 && frontier.length > 0; depth += 1) {
    const found = supByObs.all(JSON.stringify(frontier)) as {
      by_id: string;
      obs_id: string;
      raw_json: string;
      seq: number;
    }[];
    const nextIds: string[] = [];
    const unseen = found.filter((row) => !seenSup.has(row.seq));
    for (const r of unseen) {
      seenSup.add(r.seq);
      supRows.push(JSON.parse(r.raw_json) as Supersession);
      if (!obsSet.has(r.by_id)) {
        obsSet.add(r.by_id);
        nextIds.push(r.by_id);
      }
    }
    if (nextIds.length > 0) {
      const loaded = obsById.all(JSON.stringify(nextIds)) as {
        id: string;
        raw_json: string;
        unit: string;
      }[];
      for (const r of loaded) {
        unitSet.add(r.unit);
        extraObs.push(JSON.parse(r.raw_json) as Observation);
      }
    }
    frontier = nextIds;
  }

  const unitIdsJson = JSON.stringify([...unitSet]);
  const live = new Set(
    idsOf(
      db,
      `select id from unit_lines where is_drop = 0 and id ${IN}`,
      unitIdsJson
    )
  );
  const extracted = rawRowsOf<Extracted>(
    db,
    `select raw_json from extracted_lines where unit ${IN} order by seq`,
    unitIdsJson
  );
  const allChecked = [...rawRows, ...extraObs];
  const statusInputs = statusInputsOf({
    corrections,
    extracted,
    live,
    origins: allChecked,
    supersessions: supRows,
  });
  const shown = shownOf(rawRows, statusInputs);
  const byUnit = new Map(allChecked.map((o) => [o.id, o.unit]));
  return { all: rawRows, byUnit, shown, statusInputs };
}

async function finishHydrated<S extends Observation>(
  hydrated: ReturnType<typeof hydrateObservationsInDb>,
  people: PeopleReads<S>
) {
  return {
    all: hydrated.all,
    byUnit: hydrated.byUnit,
    observations: await people.project(hydrated.shown),
    statusInputs: hydrated.statusInputs,
  };
}

/** Single raw observation by required `id`. */
export function readObservationById(
  id: string,
  indexPath = INDEX_PATH
): Observation | undefined {
  return withMemoryStore((db) => {
    syncObservationsInDb(db);
    return rawRowsOf<Observation>(
      db,
      "select raw_json from observation_lines where id = ?",
      id
    )[0];
  }, indexPath);
}

/** `observation_lines` rows matching `where`, as the collector takes them. */
const readObservationRows = (
  db: Database,
  where: string,
  ...args: (string | number)[]
) =>
  db
    .query<{ raw_json: string; seq: number }, (string | number)[]>(
      `select seq, raw_json from observation_lines where ${where}`
    )
    .all(...args);

/** The pages' whole-history fallback, used only when its cursor must be rebuilt. */
export const readKeptObservationRows = (
  db: Database
): ReturnType<typeof readObservationRows> =>
  readObservationRows(db, "importance >= ?", KEEP_AT);

/** Kept siblings of reached units, including older facts reached by reverse supersession. */
export const readReachedObservationRows = (
  db: Database,
  query: {
    days: readonly string[];
    ids: readonly string[];
    recentFrom: string;
    unitIds: readonly string[];
  }
): ReturnType<typeof readObservationRows> =>
  readObservationRows(
    db,
    `importance >= ? and unit in (
    with recursive reached(id) as (
      select id from observation_lines where id ${IN} or unit ${IN} or date ${IN} or date >= ?
      union select s.obs_id from supersession_lines s join reached r on s.by_id = r.id
    ) select distinct o.unit from observation_lines o join reached r on o.id = r.id
  )`,
    KEEP_AT,
    JSON.stringify(query.ids),
    JSON.stringify(query.unitIds),
    JSON.stringify(query.days),
    query.recentFrom
  );

function obsCollector() {
  const seen = new Map<number, Observation>();
  return {
    collect(rows: readonly { raw_json: string; seq: number }[]) {
      for (const r of rows) {
        if (!seen.has(r.seq)) {
          seen.set(r.seq, JSON.parse(r.raw_json) as Observation);
        }
      }
    },
    sorted: () =>
      [...seen.entries()].sort(([a], [b]) => a - b).map(([, o]) => o),
  };
}

function rawSubjectsFor<S extends Observation>(
  db: Database,
  people: PeopleReads<S>,
  subjects: readonly string[]
): string[] {
  const wanted = new Set(subjects);
  return db
    .query<{ subject: string }, []>(
      "select distinct subject from obs_subjects_raw"
    )
    .all()
    .map((r) => r.subject)
    .filter((s) => wanted.has(people.refOf(s)));
}

/** The observations `select` collects, hydrated as `observationsNow` shows them (C2). */
export function readHydratedObservations<S extends Observation>(
  people: PeopleReads<S>,
  indexPath: string,
  select: (
    db: Database,
    collect: (rows: readonly { raw_json: string; seq: number }[]) => void
  ) => void,
  afterHydrate?: (
    db: Database,
    out: ReturnType<typeof hydrateObservationsInDb>
  ) => void
) {
  const hydrated = withMemoryStore((db) => {
    syncUnitsInDb(db);
    syncObservationsInDb(db);
    const bag = obsCollector();
    select(db, bag.collect);
    const out = hydrateObservationsInDb(db, bag.sorted(), people);
    afterHydrate?.(db, out);
    return out;
  }, indexPath);
  return finishHydrated(hydrated, people);
}

const emptyHydratedObservations = <S extends Observation>(
  people: PeopleReads<S>,
  indexPath: string
) =>
  finishHydrated(
    withMemoryStore((db) => hydrateObservationsInDb(db, [], people), indexPath),
    people
  );

/** Step records and every reading of their source lines, so succession sees the same siblings as the book. */
export const readStepObservations = <S extends Observation>(
  refs: readonly string[],
  people: PeopleReads<S>,
  indexPath = INDEX_PATH
): ReturnType<typeof readHydratedObservations<S>> => {
  if (refs.length === 0) {
    return emptyHydratedObservations(people, indexPath);
  }
  const keys = JSON.stringify(refs);
  return readHydratedObservations(people, indexPath, (db, collect) => {
    collect(
      readObservationRows(
        db,
        `source_ref in (
      select source_ref from observation_lines where id ${IN}
      union select source_ref from observation_lines where unit ${IN}
    )`,
        keys,
        keys
      )
    );
  });
};

/** Refs matching `refs` plus every observation and unit id sharing their source lines (for `readThreadBook`). */
export const readStepObservationRefs = async <S extends Observation>(
  refs: readonly string[],
  people: PeopleReads<S>,
  indexPath = INDEX_PATH
): Promise<string[]> => {
  const { all } = await readStepObservations(refs, people, indexPath);
  return [...refs, ...all.flatMap((o) => [o.id, o.unit])];
};

/** Step observations with source siblings, external superseding timestamps via `readObservationsByIds`, and step episodes. */
export const readStepBookInputs = async <S extends Observation>(
  refs: readonly string[],
  people: PeopleReads<S>,
  indexPath = INDEX_PATH
): Promise<{
  episodes: Episode[];
  now: Awaited<ReturnType<typeof readStepObservations<S>>> & {
    extraAtById: Map<string, string>;
  };
}> => {
  const now = await readStepObservations(refs, people, indexPath);
  const loadedIds = new Set(now.observations.map((o) => o.id));
  const external = [...now.statusInputs.retired.values()]
    .filter((r) => r.by !== r.observation)
    .map((r) => r.by);
  const obsIds = [
    ...new Set(
      external.filter((by) => by.startsWith("obs_") && !loadedIds.has(by))
    ),
  ];
  const epIds = [...new Set(external.filter((by) => by.startsWith("ep_")))];
  const supBy =
    obsIds.length > 0
      ? await readObservationsByIds(obsIds, people, indexPath)
      : undefined;
  return {
    episodes: readEpisodesForUnits(
      { extraIds: epIds, unitIds: refs },
      people.corrections,
      indexPath
    ),
    now: {
      ...now,
      extraAtById: new Map(
        (supBy?.observations ?? []).map((o): [string, string] => [o.id, o.at])
      ),
    },
  };
};

/** Observations by `ids` as `observationsNow(people)` shows them filtered to those ids, in its shape (C2). */
export function readObservationsByIds<S extends Observation>(
  ids: readonly string[],
  people: PeopleReads<S>,
  indexPath = INDEX_PATH
) {
  if (ids.length === 0) {
    return emptyHydratedObservations(people, indexPath);
  }
  return readHydratedObservations(people, indexPath, (db, collect) => {
    collect(readObservationRows(db, `id ${IN}`, JSON.stringify(ids)));
  });
}

/** Raw observations matching any of `ids`, `unitIds`, or `sourceRefs` (for `delete-from-memory.ts`). */
export function readObservationsForRefs(
  query: {
    ids: readonly string[];
    sourceRefs: readonly string[];
    unitIds: readonly string[];
  },
  indexPath = INDEX_PATH
): Observation[] {
  if (
    query.ids.length === 0 &&
    query.unitIds.length === 0 &&
    query.sourceRefs.length === 0
  ) {
    return [];
  }
  return withMemoryStore((db) => {
    syncObservationsInDb(db);
    const bag = obsCollector();
    const normalized = [...new Set(query.sourceRefs.map(refKeyOf))];
    bag.collect(readObservationRows(db, `id ${IN}`, JSON.stringify(query.ids)));
    bag.collect(
      readObservationRows(db, `unit ${IN}`, JSON.stringify(query.unitIds))
    );
    bag.collect(
      readObservationRows(db, `source_ref ${IN}`, JSON.stringify(normalized))
    );
    return bag.sorted();
  }, indexPath);
}

/** Observations for `appointments.ts`: `when >= fromDay`, undated recent plans (`date >= undatedFromDay`), or `includeIds`. */
export function readObservationsAhead<S extends Observation>(
  people: PeopleReads<S>,
  query: {
    fromDay: string;
    includeIds: readonly string[];
    undatedFromDay: string;
  },
  indexPath = INDEX_PATH
) {
  return readHydratedObservations(people, indexPath, (db, collect) => {
    collect(readObservationRows(db, "when_day >= ?", query.fromDay));
    collect(readObservationRows(db, "date >= ?", query.undatedFromDay));
    collect(
      readObservationRows(db, `id ${IN}`, JSON.stringify(query.includeIds))
    );
  });
}

/** Observations whose `date` falls in `[range.from, range.to]` (for `doubts.ts` `memoryLinesNow`). */
export function readObservationsInRange<S extends Observation>(
  people: PeopleReads<S>,
  range: { from: string; to: string },
  indexPath = INDEX_PATH
) {
  return readHydratedObservations(people, indexPath, (db, collect) => {
    collect(
      readObservationRows(
        db,
        "date >= ? and date <= ? order by seq",
        range.from,
        range.to
      )
    );
  });
}

/** Observations for `unitIds` plus `extraIds` (for `doubts.ts` `memoryLinesNow` over specific units). */
export function readObservationsForUnits<S extends Observation>(
  people: PeopleReads<S>,
  query: { extraIds?: readonly string[]; unitIds: readonly string[] },
  indexPath = INDEX_PATH
) {
  if (query.unitIds.length === 0 && (query.extraIds?.length ?? 0) === 0) {
    return emptyHydratedObservations(people, indexPath);
  }
  return readHydratedObservations(people, indexPath, (db, collect) => {
    collect(
      readObservationRows(db, `unit ${IN}`, JSON.stringify(query.unitIds))
    );
    collect(
      readObservationRows(db, `id ${IN}`, JSON.stringify(query.extraIds ?? []))
    );
  });
}

/** Episodes touching `unitIds` plus `extraIds` (for `doubts.ts` `memoryLinesNow` over specific units). */
export function readEpisodesForUnits(
  query: { extraIds?: readonly string[]; unitIds: readonly string[] },
  corrections: Correction[],
  indexPath = INDEX_PATH
): Episode[] {
  return episodesInDayOrder(
    readEpisodeLinesForUnits(query, indexPath),
    corrections
  );
}

/** Observations whose `date` or `when` is in `dates` (for `naming-day.ts`). */
export function readObservationsForDays<S extends Observation>(
  people: PeopleReads<S>,
  query: { dates: readonly string[] },
  indexPath = INDEX_PATH
) {
  if (query.dates.length === 0) {
    return emptyHydratedObservations(people, indexPath);
  }
  return readHydratedObservations(people, indexPath, (db, collect) => {
    const json = JSON.stringify(query.dates);
    collect(readObservationRows(db, `date ${IN}`, json));
    collect(readObservationRows(db, `when_day ${IN}`, json));
  });
}

/** Observations for `extract.ts`: units in `unitIds`, all recent facts (`date >= recentFromDay`), plus lasting facts (`date >= priorFromDay`) for `priorSubjects`. */
export function readObservationsForExtract<S extends Observation>(
  people: PeopleReads<S>,
  query: {
    priorFromDay: string;
    priorSubjects: readonly string[];
    recentFromDay: string;
    unitIds: readonly string[];
  },
  indexPath = INDEX_PATH
) {
  return readHydratedObservations(
    people,
    indexPath,
    (db, collect) => {
      collect(readObservationRows(db, "date >= ?", query.recentFromDay));
      collect(
        readObservationRows(db, `unit ${IN}`, JSON.stringify(query.unitIds))
      );
      if (query.priorSubjects.length > 0) {
        collect(
          readObservationRows(
            db,
            `id in (select obs_id from obs_subjects_raw where subject ${IN}) and date >= ?`,
            JSON.stringify(rawSubjectsFor(db, people, query.priorSubjects)),
            query.priorFromDay
          )
        );
      }
    },
    (db, out) => {
      // Also fetch all `extracted_lines` for `query.unitIds` so `standing` covers units with zero prior observations yet.
      if (query.unitIds.length === 0) {
        return;
      }
      const missingUnits = query.unitIds.filter(
        (u) => !out.statusInputs.standing.has(u)
      );
      if (missingUnits.length === 0) {
        return;
      }
      const json = JSON.stringify(missingUnits);
      const extra = rawRowsOf<Extracted>(
        db,
        `select raw_json from extracted_lines where unit ${IN} order by seq`,
        json
      );
      for (const [u, list] of standingReadings(extra)) {
        out.statusInputs.standing.set(u, list);
      }
      for (const id of idsOf(
        db,
        `select id from unit_lines where is_drop = 0 and id ${IN}`,
        json
      )) {
        out.statusInputs.live.add(id);
      }
    }
  );
}

/** Voice/chapter units mentioning any person in `subjects` (for `personal/personas.ts`, replacing whole `readUnits()`). */
export const readVoiceUnitsForPeople = (
  subjects: readonly string[],
  people: Pick<PeopleReads, "corrections" | "refOf">,
  indexPath = INDEX_PATH
): Unit[] => {
  if (subjects.length === 0) {
    return [];
  }
  const wanted = new Set(subjects);
  const deleted = deletionsNow();
  return withMemoryStore((db) => {
    syncUnitsInDb(db);
    const rawRefs = idsOf(
      db,
      "select distinct person as id from unit_people_raw"
    ).filter((p) => wanted.has(people.refOf(p)));
    if (rawRefs.length === 0) {
      return [];
    }
    const q = `select distinct u.raw_json from unit_lines u join unit_people_raw p on p.unit = u.id where u.is_drop = 0 and u.source in ('voice', 'voice-notes', 'lifelog') and p.person ${IN} order by u.date, u.id`;
    return rawRowsOf<Unit>(db, q, JSON.stringify(rawRefs))
      .filter((u) => !deleted.refs.has(u.id))
      .map((u) => unitNow(u, people.refOf));
  }, indexPath);
};
