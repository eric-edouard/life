import type { Database } from "bun:sqlite";

import type { Correction } from "../../records/correction";
import type { Episode } from "../../records/episode";
import type { Extracted } from "../../records/extracted";
import type { Observation } from "../../records/observation";
import type { Supersession } from "../../records/supersession";
import type { Unit } from "../../records/unit";
import { KEEP_AT } from "../../records/unit";
import { deletionsNow } from "../corrections/corrections";
import {
  isGone,
  isObservationDeleted,
  NO_DELETIONS,
  refKeyOf,
  whyNow,
} from "../corrections/deletions";
import type { ObservationStatusInputs } from "../corrections/status-folds";
import {
  shownOf,
  standingReadings,
  statusInputsOf,
} from "../corrections/status-folds";
import { INDEX, UNITS } from "../store/memory-paths";
import {
  IN,
  idsOf,
  isFolderSyncNeeded,
  rawRowDecoderOf,
  rawRowsOf,
} from "../store/projection";
import { unitNow } from "../units/unit-now";
import type { HandleFrom } from "../units/units";
import {
  episodeLinesForIds,
  episodesInDayOrder,
  isEpisodesDirty,
  readEpisodesForUnits,
} from "./memory-episode-reads";
import {
  syncEpisodesInDb,
  syncObservationsInDb,
  syncUnitsInDb,
  withMemoryStore,
  withMemoryStoreRead,
} from "./memory-store";

export {
  episodesInDayOrder,
  readEpisodeLineById,
  readEpisodeLinesForUnits,
  readEpisodeLinesForWindow,
  readEpisodesForUnits,
  readEpisodesOverlapping,
  readRecentEpisodesForPeople,
} from "./memory-episode-reads";

/** What the indexed readers need of the people fold: his corrections and how shown observations read today
 * (`projectObservationsNow`), given by the caller that holds people (`peopleReadsOf`). */
export interface PeopleReads<S extends Observation = Observation> {
  corrections: Correction[];
  project: (shown: Observation[]) => Promise<S[]>;
  refOf: (ref: string, from?: HandleFrom, inConversation?: string) => string;
}

// Required-bound indexed readers over `LIFE_STATE_DIR/memory/index.sqlite`. Raw JSONL lines are stored verbatim in SQLite;
// existing JS folds (`episodesNow` with id-closure, `observationStatusOf`, `standingReadings`, `retiredBy`,
// `deletionsOf`) run at read time so narrow results equal whole-log folds filtered.

const isUnitsDirty = (db: Database) => isFolderSyncNeeded(db, UNITS);

/** Raw stored units by explicit `ids` (including deleted units, for deletion-scope checks); `busyMs === 0` reads read-only, else waits `busyMs` at most (`withMemoryStoreRead`). */
export function readRawUnitsByIds(
  ids: readonly string[],
  indexPath = INDEX,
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
  indexPath = INDEX,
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
  const supByObs = db.prepare<
    {
      by_id: string;
      obs_id: string;
      raw_json: string;
      seq: number;
    },
    [string]
  >(
    "select seq, obs_id, by_id, raw_json from supersession_lines where obs_id in (select value from json_each(?))"
  );
  const obsById = db.prepare<
    {
      id: string;
      raw_json: string;
      unit: string;
    },
    [string]
  >(
    "select id, unit, raw_json from observation_lines where id in (select value from json_each(?))"
  );
  const extraObs: Observation[] = [];
  const decodeSup = rawRowDecoderOf<Supersession>();
  const decodeObs = rawRowDecoderOf<Observation>();
  for (let depth = 0; depth < 8 && frontier.length > 0; depth += 1) {
    const found = supByObs.all(JSON.stringify(frontier));
    const nextIds: string[] = [];
    const unseen = found.filter((row) => !seenSup.has(row.seq));
    for (const r of unseen) {
      seenSup.add(r.seq);
      supRows.push(decodeSup(r.raw_json));
      if (!obsSet.has(r.by_id)) {
        obsSet.add(r.by_id);
        nextIds.push(r.by_id);
      }
    }
    if (nextIds.length > 0) {
      const loaded = obsById.all(JSON.stringify(nextIds));
      for (const r of loaded) {
        unitSet.add(r.unit);
        extraObs.push(decodeObs(r.raw_json));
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
  // Decide deleted `why` here where `extraObs` is loaded, so every consumer gets the complete answer.
  const deleted = statusInputs.deleted ?? NO_DELETIONS;
  if (
    statusInputs.retired.size > 0 &&
    (deleted.refs.size > 0 ||
      deleted.cuts.size > 0 ||
      deleted.oldHashes.size > 0)
  ) {
    const gone = new Set(
      allChecked.flatMap((o) =>
        isGone(o.id, deleted) || isObservationDeleted(o, deleted) ? [o.id] : []
      )
    );
    for (const [id, r] of statusInputs.retired) {
      if (isGone(id, deleted)) {
        gone.add(id);
      }
      if (isGone(r.by, deleted)) {
        gone.add(r.by);
      }
    }
    if (gone.size > 0) {
      statusInputs.retired = new Map(
        [...statusInputs.retired].map(([id, r]) => [id, whyNow(r, gone)])
      );
    }
  }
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
  indexPath = INDEX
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
  const decodeObs = rawRowDecoderOf<Observation>();
  return {
    collect(rows: readonly { raw_json: string; seq: number }[]) {
      for (const r of rows) {
        if (!seen.has(r.seq)) {
          seen.set(r.seq, decodeObs(r.raw_json));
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
    select(db, (rows) => bag.collect(rows));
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
  indexPath = INDEX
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
  indexPath = INDEX
): Promise<string[]> => {
  const { all } = await readStepObservations(refs, people, indexPath);
  return [...refs, ...all.flatMap((o) => [o.id, o.unit])];
};

const ACTIONABLE_OBS_SQL = "type in ('promise', 'to_do', 'waiting_on_someone')";

const finishStepBookInputs = async <S extends Observation>(
  now: Awaited<ReturnType<typeof readHydratedObservations<S>>>,
  unitIds: readonly string[],
  people: PeopleReads<S>,
  indexPath: string
): Promise<{
  episodes: Episode[];
  now: Awaited<ReturnType<typeof readHydratedObservations<S>>> & {
    extraAtById: Map<string, string>;
  };
}> => {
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
      { extraIds: epIds, unitIds },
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

/** Step observations with source siblings, external superseding timestamps via `readObservationsByIds`, and step episodes. */
export const readStepBookInputs = async <S extends Observation>(
  refs: readonly string[],
  people: PeopleReads<S>,
  indexPath = INDEX
) =>
  await finishStepBookInputs(
    await readStepObservations(refs, people, indexPath),
    refs,
    people,
    indexPath
  );

/** Indexed matter-records inputs (C2): step refs, actionable owner-step observations, recent observations since `recentFromDay`, their source siblings, external superseding timestamps, and step episodes. */
export const readMatterRecordInputs = async <S extends Observation>(
  query: { recentFromDay: string; stepRefs: readonly string[] },
  people: PeopleReads<S>,
  indexPath = INDEX
) => {
  const now = await readHydratedObservations(
    people,
    indexPath,
    (db, collect) => {
      // IN tests membership once per observation even when several paths reach its source.
      const keys = JSON.stringify(query.stepRefs);
      collect(
        readObservationRows(
          db,
          `source_ref in (
            select source_ref from observation_lines where id ${IN}
            union all select source_ref from observation_lines where unit ${IN}
            union all select source_ref from observation_lines where ${ACTIONABLE_OBS_SQL}
            union all select source_ref from observation_lines where date >= ?
          )`,
          keys,
          keys,
          query.recentFromDay
        )
      );
    }
  );
  return await finishStepBookInputs(now, query.stepRefs, people, indexPath);
};

/** Observations matching explicit `ids` or canonicalized `subjects`, with `source_ref` siblings for re-read succession (for `owner-request-poll-slices.ts`, C2). */
export function readObservationsForIdsAndSubjects<S extends Observation>(
  query: { ids: readonly string[]; subjects: readonly string[] },
  people: PeopleReads<S>,
  indexPath = INDEX
) {
  if (query.ids.length === 0 && query.subjects.length === 0) {
    return emptyHydratedObservations(people, indexPath);
  }
  return readHydratedObservations(people, indexPath, (db, collect) => {
    if (query.ids.length > 0) {
      collect(
        readObservationRows(
          db,
          `source_ref in (select source_ref from observation_lines where id ${IN})`,
          JSON.stringify(query.ids)
        )
      );
    }
    if (query.subjects.length > 0) {
      const raw = rawSubjectsFor(db, people, query.subjects);
      if (raw.length > 0) {
        collect(
          readObservationRows(
            db,
            `source_ref in (select source_ref from observation_lines where id in (select obs_id from obs_subjects_raw where subject ${IN}))`,
            JSON.stringify(raw)
          )
        );
      }
    }
  });
}

/** Observations by `ids` as `observationsNow(people)` shows them filtered to those ids, in its shape (C2). */
export function readObservationsByIds<S extends Observation>(
  ids: readonly string[],
  people: PeopleReads<S>,
  indexPath = INDEX
) {
  if (ids.length === 0) {
    return emptyHydratedObservations(people, indexPath);
  }
  return readHydratedObservations(people, indexPath, (db, collect) => {
    collect(readObservationRows(db, `id ${IN}`, JSON.stringify(ids)));
  });
}

/** Words of a text searched at most. shortcut: a very long recording is searched by its first ones, raise it if a fact its end needed is missed. */
const SEARCHED_WORDS = 400;

/** The ids of the standing facts up to `toDay` most like `text`, best first by the full-text index's own ranking (rare shared words weigh most). */
export function readObservationIdsByWords(
  text: string,
  query: { max: number; notOfUnits: readonly string[]; toDay: string },
  indexPath = INDEX
): string[] {
  const words = [
    ...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)),
  ].slice(0, SEARCHED_WORDS);
  if (words.length === 0) {
    return [];
  }
  return withMemoryStore(
    (db) =>
      db
        .query<{ id: string }, [string, string, string, number]>(
          `select o.id from search s join observations o on o.id = s.id
            where search match ? and o.superseded_by is null and o.date <= ?
              and o.unit not in (select value from json_each(?))
            order by rank limit ?`
        )
        .all(
          words.map((w) => `"${w}"`).join(" OR "),
          query.toDay,
          JSON.stringify(query.notOfUnits),
          query.max
        )
        .map((r) => r.id),
    indexPath
  );
}

/** Raw observations matching any of `ids`, `unitIds`, or `sourceRefs` (for `delete-from-memory.ts`). */
export function readObservationsForRefs(
  query: {
    ids: readonly string[];
    sourceRefs: readonly string[];
    unitIds: readonly string[];
  },
  indexPath = INDEX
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
  indexPath = INDEX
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
  indexPath = INDEX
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
  indexPath = INDEX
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

/** Observations whose `date` or `when` is in `dates` (for `naming-day.ts`). */
export function readObservationsForDays<S extends Observation>(
  people: PeopleReads<S>,
  query: { dates: readonly string[] },
  indexPath = INDEX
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

/** Observations for `extract.ts`: units in `unitIds`, facts retired by those units, all recent facts (`date >= recentFromDay`), plus lasting facts (`date >= priorFromDay`) for `priorSubjects`. */
export function readObservationsForExtract<S extends Observation>(
  people: PeopleReads<S>,
  query: {
    priorFromDay: string;
    priorSubjects: readonly string[];
    recentFromDay: string;
    unitIds: readonly string[];
  },
  indexPath = INDEX
) {
  return readHydratedObservations(
    people,
    indexPath,
    (db, collect) => {
      collect(readObservationRows(db, "date >= ?", query.recentFromDay));
      collect(
        readObservationRows(db, `unit ${IN}`, JSON.stringify(query.unitIds))
      );
      if (query.unitIds.length > 0) {
        collect(
          readObservationRows(
            db,
            `id in (select s.obs_id from supersession_lines s join observation_lines o on o.id = s.by_id where o.unit ${IN})`,
            JSON.stringify(query.unitIds)
          )
        );
      }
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
  indexPath = INDEX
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

export { readAnsweredCorrectionsPage } from "./answered-checks";
export { hiddenIdsIn, withoutHiddenEpisodes } from "./hidden-source-reads";
export { readIndex } from "../store/read-index";
