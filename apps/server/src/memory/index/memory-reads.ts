import type { Database } from "bun:sqlite";
import { daysBefore } from "../../core/clock";
import type { Correction } from "../../records/correction";
import type { Episode } from "../../records/episode";
import type { Extracted } from "../../records/extracted";
import type { Observation } from "../../records/observation";
import type { Supersession } from "../../records/supersession";
import type { Unit } from "../../records/unit";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import { deletionsOf, refKeyOf } from "../corrections/deletions";
import { episodesNow } from "../episodes/read-episodes";
import { OWNER } from "../identity/read-truth";
import {
  isCurrent,
  type ObservationStatusInputs,
  shownOf,
} from "../observations/observation-status";
import { projectObservationsNow } from "../observations/observations-now";
import type { People } from "../people/read-people";
import { unitNow } from "../people/who";
import { daysOf } from "../time/zone-time";
import { standingReadings } from "../units/read-units";
import {
  INDEX_PATH,
  syncEpisodesInDb,
  syncObservationsInDb,
  syncUnitsInDb,
  withMemoryStore,
} from "./memory-store";
import { outdatedBy, retiredBy } from "./retirements";

// Required-bound indexed readers over `derived/memory/index.sqlite`. Raw JSONL lines are stored verbatim in SQLite;
// existing JS folds (`episodesNow` with id-closure, `observationStatusOf`, `standingReadings`, `retiredBy`,
// `deletionsOf`) run at read time so narrow results equal whole-log folds filtered.

/** Loads every `episode_lines` row for `ids` (id-closure) in `(day, line_no)` order. */
function episodeLinesForIds(db: Database, ids: readonly string[]): Episode[] {
  if (ids.length === 0) {
    return [];
  }
  return db
    .query<{ raw_json: string }, [string]>(
      "select raw_json from episode_lines where id in (select value from json_each(?)) order by day, line_no"
    )
    .all(JSON.stringify([...new Set(ids)]))
    .map((r) => JSON.parse(r.raw_json) as Episode);
}

/** Single raw episode line by required `id` (even if hidden by a correction, for `deletion-targets.ts`). */
export function readEpisodeLineById(
  id: string,
  indexPath = INDEX_PATH
): Episode | undefined {
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    const row = db
      .query<{ raw_json: string }, [string]>(
        "select raw_json from episode_lines where id = ? order by day, line_no limit 1"
      )
      .get(id);
    return row ? (JSON.parse(row.raw_json) as Episode) : undefined;
  }, indexPath);
}

/** Episodes by explicit `ids` (required), hydrated with full id-closure and `episodesNow`. */
export function readEpisodesByIds(
  ids: readonly string[],
  corrections: Correction[],
  indexPath = INDEX_PATH
): Episode[] {
  if (ids.length === 0) {
    return [];
  }
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    return episodesNow(episodeLinesForIds(db, ids), corrections).toSorted(
      (a, b) => daysOf(a)[0].localeCompare(daysOf(b)[0])
    );
  }, indexPath);
}

/** Episodes overlapping calendar day range `[range.from, range.to]` (required), with full id-closure. */
export function readEpisodesOverlapping(
  range: { from: string; to: string },
  corrections: Correction[],
  indexPath = INDEX_PATH
): Episode[] {
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    const ids = db
      .query<{ id: string }, [string, string]>(
        "select distinct id from episode_lines where start_day <= ? and end_day >= ?"
      )
      .all(range.to, range.from)
      .map((r) => r.id);
    return episodesNow(episodeLinesForIds(db, ids), corrections).toSorted(
      (a, b) => daysOf(a)[0].localeCompare(daysOf(b)[0])
    );
  }, indexPath);
}

/** Raw episode lines for `episodes.ts` (days in `[from, to]` plus any `extraIds` referenced by `wrong` corrections), id-closed. */
export function readEpisodeLinesForWindow(
  query: { extraIds?: readonly string[]; from: string; to: string },
  indexPath = INDEX_PATH
): Episode[] {
  return withMemoryStore((db) => {
    syncEpisodesInDb(db);
    const inSpan = db
      .query<{ id: string }, [string, string]>(
        "select distinct id from episode_lines where start_day <= ? and end_day >= ?"
      )
      .all(query.to, query.from)
      .map((r) => r.id);
    const byDay = db
      .query<{ id: string }, [string, string]>(
        "select distinct id from episode_lines where day >= ? and day <= ?"
      )
      .all(query.from, query.to)
      .map((r) => r.id);
    return episodeLinesForIds(db, [
      ...inSpan,
      ...byDay,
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
    const byUnit =
      query.unitIds.length > 0
        ? db
            .query<{ episode: string }, [string]>(
              "select distinct episode from episode_units where unit in (select value from json_each(?))"
            )
            .all(JSON.stringify(query.unitIds))
            .map((r) => r.episode)
        : [];
    return episodeLinesForIds(db, [...byUnit, ...(query.extraIds ?? [])]);
  }, indexPath);
}

function excludedEpisodeIdsOf(corrections: readonly Correction[]): Set<string> {
  const excluded = new Set<string>();
  for (const c of corrections) {
    if (c.kind === "wrong") {
      for (const id of c.observations) {
        excluded.add(id);
      }
    } else if (c.kind === "deleted") {
      for (const r of c.refs) {
        excluded.add(refKeyOf(r));
      }
    }
  }
  return excluded;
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
  for (const r of db
    .query<{ id: string }, [string, number]>(
      "select distinct id from episode_lines where end_day >= ? and importance >= ?"
    )
    .all(since, minImportance)) {
    ids.add(r.id);
  }
}

/** For each person/org ref in `subjects` (including `OWNER`), finds their newest surviving episode day (`>= minImportance`) and returns their `windowDays` window (for `situations.ts`). */
export function readRecentEpisodesForPeople(
  subjects: readonly string[],
  windowDays: number,
  people: People,
  minImportance = 0,
  indexPath = INDEX_PATH
): Episode[] {
  if (subjects.length === 0) {
    return [];
  }
  const wanted = new Set(subjects);
  const excluded = excludedEpisodeIdsOf(people.corrections);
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
    for (const r of rawRefs) {
      const canon = people.refOf(r.person);
      if (!wanted.has(canon) || canon === OWNER) {
        continue;
      }
      const list = byCanon.get(canon) ?? [];
      list.push(r.person);
      byCanon.set(canon, list);
    }
    const newestFor = db.prepare(
      "select episode, day from episode_people_raw where person in (select value from json_each(?)) and importance >= ? order by day desc"
    );
    const windowFor = db.prepare(
      "select episode from episode_people_raw where person in (select value from json_each(?)) and importance >= ? and day >= ?"
    );
    for (const raws of byCanon.values()) {
      const json = JSON.stringify(raws);
      const latest = (
        newestFor.all(json, minImportance) as { day: string; episode: string }[]
      ).find((r) => !excluded.has(r.episode));
      if (!latest) {
        continue;
      }
      const since = daysBefore(latest.day, windowDays);
      for (const r of windowFor.all(json, minImportance, since) as {
        episode: string;
      }[]) {
        ids.add(r.episode);
      }
    }
    return episodesNow(
      episodeLinesForIds(db, [...ids]),
      people.corrections
    ).toSorted((a, b) => daysOf(a)[0].localeCompare(daysOf(b)[0]));
  }, indexPath);
}

/**
 * Hydrates a selected set of raw `Observation[]` with exact `ObservationStatusInputs` and canonicalized people refs
 * (exact parity with `observationsNow(people)` filtered to those observations, including transitive supersession chains).
 */
function hydrateObservationsInDb(
  db: Database,
  rawRows: Observation[],
  people: People
): {
  all: Observation[];
  byUnit: Map<string, string>;
  shown: Observation[];
  statusInputs: ObservationStatusInputs;
} {
  const corrections = people.corrections ?? readCorrections();
  if (rawRows.length === 0) {
    const deleted = deletionsOf(corrections);
    return {
      all: [],
      byUnit: new Map(),
      shown: [],
      statusInputs: {
        corrections,
        deleted,
        live: new Set(),
        retired: new Map(),
        standing: new Map(),
      },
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
    for (const r of found) {
      if (seenSup.has(r.seq)) {
        continue;
      }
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
    db
      .query<{ id: string }, [string]>(
        "select id from unit_lines where is_drop = 0 and id in (select value from json_each(?))"
      )
      .all(unitIdsJson)
      .map((r) => r.id)
  );
  const extracted = db
    .query<{ raw_json: string }, [string]>(
      "select raw_json from extracted_lines where unit in (select value from json_each(?)) order by seq"
    )
    .all(unitIdsJson)
    .map((r) => JSON.parse(r.raw_json) as Extracted);
  const standing = standingReadings(extracted);
  const allChecked = [...rawRows, ...extraObs];
  const current = new Set(
    allChecked.flatMap((o) => (isCurrent({ live, standing }, o) ? [o.id] : []))
  );
  const statusInputs: ObservationStatusInputs = {
    corrections,
    deleted: deletionsOf(corrections),
    live,
    retired: retiredBy([...supRows, ...outdatedBy(corrections)], current),
    standing,
  };
  const shown = shownOf(rawRows, statusInputs);
  const byUnit = new Map(allChecked.map((o) => [o.id, o.unit]));
  return { all: rawRows, byUnit, shown, statusInputs };
}

async function finishHydrated(
  hydrated: ReturnType<typeof hydrateObservationsInDb>,
  people: People
) {
  return {
    all: hydrated.all,
    byUnit: hydrated.byUnit,
    observations: await projectObservationsNow(hydrated.shown, people),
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
    const row = db
      .query<{ raw_json: string }, [string]>(
        "select raw_json from observation_lines where id = ?"
      )
      .get(id);
    return row ? (JSON.parse(row.raw_json) as Observation) : undefined;
  }, indexPath);
}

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

function rawSubjectsFor(
  db: Database,
  people: People,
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

function readHydratedObservations(
  people: People,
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

const emptyHydratedObservations = (people: People, indexPath: string) =>
  finishHydrated(
    withMemoryStore((db) => hydrateObservationsInDb(db, [], people), indexPath),
    people
  );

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
    if (query.ids.length > 0) {
      bag.collect(
        db
          .query<{ raw_json: string; seq: number }, [string]>(
            "select seq, raw_json from observation_lines where id in (select value from json_each(?))"
          )
          .all(JSON.stringify(query.ids))
      );
    }
    if (query.unitIds.length > 0) {
      bag.collect(
        db
          .query<{ raw_json: string; seq: number }, [string]>(
            "select seq, raw_json from observation_lines where unit in (select value from json_each(?))"
          )
          .all(JSON.stringify(query.unitIds))
      );
    }
    if (query.sourceRefs.length > 0) {
      const normalized = [...new Set(query.sourceRefs.map(refKeyOf))];
      bag.collect(
        db
          .query<{ raw_json: string; seq: number }, [string]>(
            "select seq, raw_json from observation_lines where source_ref in (select value from json_each(?))"
          )
          .all(JSON.stringify(normalized))
      );
    }
    return bag.sorted();
  }, indexPath);
}

/** Observations for `appointments.ts`: `when >= fromDay`, undated recent plans (`date >= undatedFromDay`), or `includeIds`. */
export function readObservationsAhead(
  people: People,
  query: {
    fromDay: string;
    includeIds: readonly string[];
    undatedFromDay: string;
  },
  indexPath = INDEX_PATH
) {
  return readHydratedObservations(people, indexPath, (db, collect) => {
    collect(
      db
        .query<{ raw_json: string; seq: number }, [string]>(
          "select seq, raw_json from observation_lines where when_day >= ?"
        )
        .all(query.fromDay)
    );
    collect(
      db
        .query<{ raw_json: string; seq: number }, [string]>(
          "select seq, raw_json from observation_lines where date >= ?"
        )
        .all(query.undatedFromDay)
    );
    if (query.includeIds.length > 0) {
      collect(
        db
          .query<{ raw_json: string; seq: number }, [string]>(
            "select seq, raw_json from observation_lines where id in (select value from json_each(?))"
          )
          .all(JSON.stringify(query.includeIds))
      );
    }
  });
}

/** Observations whose `date` falls in `[range.from, range.to]` (for `doubts.ts` `memoryLinesNow`). */
export function readObservationsInRange(
  people: People,
  range: { from: string; to: string },
  indexPath = INDEX_PATH
) {
  return readHydratedObservations(people, indexPath, (db, collect) => {
    collect(
      db
        .query<{ raw_json: string; seq: number }, [string, string]>(
          "select seq, raw_json from observation_lines where date >= ? and date <= ? order by seq"
        )
        .all(range.from, range.to)
    );
  });
}

/** Observations for `unitIds` plus `extraIds` (for `doubts.ts` `memoryLinesNow` over specific units). */
export function readObservationsForUnits(
  people: People,
  query: { extraIds?: readonly string[]; unitIds: readonly string[] },
  indexPath = INDEX_PATH
) {
  if (query.unitIds.length === 0 && (query.extraIds?.length ?? 0) === 0) {
    return emptyHydratedObservations(people, indexPath);
  }
  return readHydratedObservations(people, indexPath, (db, collect) => {
    if (query.unitIds.length > 0) {
      collect(
        db
          .query<{ raw_json: string; seq: number }, [string]>(
            "select seq, raw_json from observation_lines where unit in (select value from json_each(?))"
          )
          .all(JSON.stringify(query.unitIds))
      );
    }
    if (query.extraIds && query.extraIds.length > 0) {
      collect(
        db
          .query<{ raw_json: string; seq: number }, [string]>(
            "select seq, raw_json from observation_lines where id in (select value from json_each(?))"
          )
          .all(JSON.stringify(query.extraIds))
      );
    }
  });
}

/** Episodes touching `unitIds` plus `extraIds` (for `doubts.ts` `memoryLinesNow` over specific units). */
export function readEpisodesForUnits(
  query: { extraIds?: readonly string[]; unitIds: readonly string[] },
  corrections: Correction[],
  indexPath = INDEX_PATH
): Episode[] {
  const lines = readEpisodeLinesForUnits(query, indexPath);
  return episodesNow(lines, corrections).toSorted((a, b) =>
    daysOf(a)[0].localeCompare(daysOf(b)[0])
  );
}

/** Observations whose `date` or `when` is in `dates` (for `naming-day.ts`). */
export function readObservationsForDays(
  people: People,
  query: { dates: readonly string[] },
  indexPath = INDEX_PATH
) {
  if (query.dates.length === 0) {
    return emptyHydratedObservations(people, indexPath);
  }
  return readHydratedObservations(people, indexPath, (db, collect) => {
    const json = JSON.stringify(query.dates);
    collect(
      db
        .query<{ raw_json: string; seq: number }, [string]>(
          "select seq, raw_json from observation_lines where date in (select value from json_each(?))"
        )
        .all(json)
    );
    collect(
      db
        .query<{ raw_json: string; seq: number }, [string]>(
          "select seq, raw_json from observation_lines where when_day in (select value from json_each(?))"
        )
        .all(json)
    );
  });
}

/** Observations for `extract.ts`: units in `unitIds`, all recent facts (`date >= recentFromDay`), plus lasting facts (`date >= priorFromDay`) for `priorSubjects`. */
export function readObservationsForExtract(
  people: People,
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
      collect(
        db
          .query<{ raw_json: string; seq: number }, [string]>(
            "select seq, raw_json from observation_lines where date >= ?"
          )
          .all(query.recentFromDay)
      );
      if (query.unitIds.length > 0) {
        collect(
          db
            .query<{ raw_json: string; seq: number }, [string]>(
              "select seq, raw_json from observation_lines where unit in (select value from json_each(?))"
            )
            .all(JSON.stringify(query.unitIds))
        );
      }
      if (query.priorSubjects.length > 0) {
        const rawSubjs = rawSubjectsFor(db, people, query.priorSubjects);
        if (rawSubjs.length > 0) {
          collect(
            db
              .query<{ raw_json: string; seq: number }, [string, string]>(
                "select o.seq, o.raw_json from observation_lines o join obs_subjects_raw s on s.obs_id = o.id where s.subject in (select value from json_each(?)) and o.date >= ?"
              )
              .all(JSON.stringify(rawSubjs), query.priorFromDay)
          );
        }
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
      const extra = db
        .query<{ raw_json: string }, [string]>(
          "select raw_json from extracted_lines where unit in (select value from json_each(?)) order by seq"
        )
        .all(JSON.stringify(missingUnits))
        .map((r) => JSON.parse(r.raw_json) as Extracted);
      for (const [u, list] of standingReadings(extra)) {
        out.statusInputs.standing.set(u, list);
      }
      for (const r of db
        .query<{ id: string }, [string]>(
          "select id from unit_lines where is_drop = 0 and id in (select value from json_each(?))"
        )
        .all(JSON.stringify(missingUnits))) {
        out.statusInputs.live.add(r.id);
      }
    }
  );
}

/** Observations at or above `minImportance` matching `subjects` (or owner/area targets when `includeAllKeepAt` is set). */
export function readObservationsForSubjects(
  people: People,
  query: {
    includeAllKeepAt?: boolean;
    minImportance: number;
    subjects: readonly string[];
  },
  indexPath = INDEX_PATH
) {
  if (!query.includeAllKeepAt && query.subjects.length === 0) {
    return emptyHydratedObservations(people, indexPath);
  }
  return readHydratedObservations(people, indexPath, (db, collect) => {
    if (query.includeAllKeepAt) {
      collect(
        db
          .query<{ raw_json: string; seq: number }, [number]>(
            "select seq, raw_json from observation_lines where importance >= ?"
          )
          .all(query.minImportance)
      );
      return;
    }
    const rawSubjs = rawSubjectsFor(db, people, query.subjects);
    if (rawSubjs.length === 0) {
      return;
    }
    collect(
      db
        .query<{ raw_json: string; seq: number }, [string, number]>(
          "select distinct o.seq, o.raw_json from observation_lines o join obs_subjects_raw s on s.obs_id = o.id where s.subject in (select value from json_each(?)) and o.importance >= ? order by o.seq"
        )
        .all(JSON.stringify(rawSubjs), query.minImportance)
    );
  });
}

/** Voice/chapter units mentioning any person in `subjects` (for `personal/personas.ts`, replacing whole `readUnits()`). */
export function readVoiceUnitsForPeople(
  subjects: readonly string[],
  people: People,
  indexPath = INDEX_PATH
): Unit[] {
  if (subjects.length === 0) {
    return [];
  }
  const wanted = new Set(subjects);
  const deleted = deletionsNow();
  return withMemoryStore((db) => {
    syncUnitsInDb(db);
    const rawRefs = db
      .query<{ person: string }, []>(
        "select distinct person from unit_people_raw"
      )
      .all()
      .map((r) => r.person)
      .filter((p) => wanted.has(people.refOf(p)));
    if (rawRefs.length === 0) {
      return [];
    }
    return db
      .query<{ raw_json: string }, [string]>(
        "select distinct u.raw_json from unit_lines u join unit_people_raw p on p.unit = u.id where u.is_drop = 0 and u.source in ('voice', 'voice-notes', 'lifelog') and p.person in (select value from json_each(?)) order by u.date, u.id"
      )
      .all(JSON.stringify(rawRefs))
      .map((r) => JSON.parse(r.raw_json) as Unit)
      .filter((u) => !deleted.refs.has(u.id))
      .map((u) => unitNow(u, people.refOf));
  }, indexPath);
}
