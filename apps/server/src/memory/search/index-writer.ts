import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { hasAddOn } from "../../core/add-ons";
import { EMBEDDER_MODEL, textHashOf } from "../../core/embedder";
import {
  newestIn,
  readChangeStamp,
  readFileStamp,
  readLogSince,
} from "../../core/files";
import type { Episode } from "../../records/episode";
import type {
  Extracted,
  Observation,
  Supersession,
} from "../../records/observation";
import type { Unit } from "../../records/unit";
import { Verdict } from "../../records/verdict";
import { deletionsNow } from "../corrections/corrections";
import { deletionsOf } from "../corrections/deletions";
import { episodesNow } from "../episodes/read-episodes";
import { OWNER, TRUTH } from "../identity/read-truth";
import {
  deleteFileCursor,
  MEMORY_STORE_SCHEMA,
  MEMORY_STORE_VERSION,
  openMemoryStore,
  readFileCursor,
  readStateStamp,
  syncEpisodesInDb,
  syncObservationsInDb,
  syncUnitsInDb,
  withMemoryStore,
  writeFileCursor,
  writeStateStamp,
} from "../index/memory-store";
import { outdatedBy, retiredBy } from "../index/retirements";
import {
  isCitedOnlyByFrozen,
  isCurrent,
  type ObservationStatusInputs,
  observationStatusOf,
  shownOf,
} from "../observations/observation-status";
import { projectObservationsNow } from "../observations/observations-now";
import { forReaders } from "../pages/status-inputs";
import {
  currentSummaries,
  type HeldSummary,
  summaryTextOf,
} from "../people/conversation-summaries";
import { peopleStampOf } from "../people/people-stamp";
import { onlyHisWithOf } from "../people/person-units";
import { type People, readPeople } from "../people/read-people";
import { unitNow } from "../people/who";
import {
  INDEX,
  PAGES,
  READ_REPLIES,
  UNRESOLVED,
  VERDICTS,
} from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { daysOf } from "../time/zone-time";
import { readPassageTexts } from "../units/passages";
import { standingReadings } from "../units/read-units";
import { kindOf } from "../units/sources";
import { readVerdicts, type Verdicts, verdictOf } from "../units/unit-verdicts";
import {
  CURRENT,
  episodeTextNow,
  OBSERVATION_TEXT,
  UNIT_TEXT,
} from "./index-rows";

// derived/memory/index.sqlite: the one incremental maintenance path (`reindex`), `buildIndex` (for isolated tests),
// `hasTruthChanged` (watcher voice-unit resync on truth/ edit), and `readSearchedTexts` (for `embedNew`).

/** The supersession that retired `o`, if any (`observationStatusOf`). */
function retirement(o: Observation, statusInputs: ObservationStatusInputs) {
  const s = observationStatusOf(o, statusInputs);
  return s.state === "retired" ? s : null;
}

/** Where each standing episode lives (`episode_days`) and who it is with as of today (`episode_people`). */
interface EpisodeRows {
  days: { day: string; episode: string }[];
  people: { episode: string; person: string }[];
}

/** A unit and its verdict, as the index holds them. */
interface IndexedUnit {
  unit: Unit;
  verdict?: Verdict;
}

/**
 * The index rows of `units`: who each is with as of today (the table keeps each once), and its verdict. A chat-day only
 * he wrote in is with whoever its key or name names (`onlyHisWithOf`), so their reads find it.
 */
const indexedOf = (units: Unit[], people: People, verdicts: Verdicts) =>
  units.map((unit) => {
    const now = unitNow(unit, people.refOf);
    const withThem =
      kindOf(unit.source) === "chat" &&
      now.people.every((p) => p === OWNER) &&
      onlyHisWithOf(
        {
          chat: unit.key,
          chatName: unit.title === unit.key ? null : unit.title,
          source: unit.source,
        },
        people.resolve
      );
    return {
      unit: withThem ? { ...now, people: [...now.people, withThem] } : now,
      verdict: verdictOf(verdicts, unit),
    };
  });

/** `insert or ignore` into `db`'s `table` of `n` columns. */
const insertInto = (db: Database, table: string, n: number) =>
  db.prepare(
    `insert or ignore into ${table} values (${new Array(n).fill("?").join(", ")})`
  );

/** The units' rows: titles, a chapter's or repo-day's summary, the topics of their verdicts, their people. */
function indexUnits(db: Database, units: IndexedUnit[]) {
  const unitRow = insertInto(db, "units", 10);
  const unitText = insertInto(db, "unit_search", 4);
  const unitTopic = insertInto(db, "unit_topics", 2);
  const unitPerson = insertInto(db, "unit_people", 2);
  const hash = insertInto(db, "search_hashes", 2);
  for (const { unit: u, verdict: v } of units) {
    const tags = v?.topics ?? [];
    unitRow.run(
      u.id,
      u.date,
      u.source,
      u.title,
      v?.importance ?? null,
      v?.type ?? null,
      v?.area ?? null,
      tags.join(", "),
      u.stats.items,
      u.key
    );
    unitText.run(u.id, u.title, u.summary ?? "", tags.join(" "));
    hash.run(
      u.id,
      textHashOf(
        EMBEDDER_MODEL,
        `${u.title}\n${u.summary ?? ""}\n${tags.join(" ")}`
      )
    );
    for (const t of tags) {
      unitTopic.run(u.id, t);
    }
    for (const p of u.people) {
      unitPerson.run(u.id, p);
    }
  }
}

function indexObservations(
  db: Database,
  observations: readonly Observation[],
  statusInputs: ObservationStatusInputs
) {
  const row = insertInto(db, "observations", 17);
  const text = insertInto(db, "search", 3);
  const link = insertInto(db, "observation_subjects", 2);
  const hash = insertInto(db, "search_hashes", 2);
  let count = 0;
  for (const o of observations) {
    if (isCitedOnlyByFrozen(o, statusInputs)) {
      continue;
    }
    const retired = retirement(o, statusInputs);
    row.run(
      o.id,
      o.unit,
      o.date,
      o.at,
      o.type,
      o.area,
      o.importance,
      o.confidence,
      o.speaker,
      o.source.channel,
      o.source.ref,
      o.text,
      o.quote,
      o.validFrom,
      retired?.validTo ?? o.validTo,
      o.when,
      retired?.by ?? null
    );
    text.run(o.id, o.text, o.quote);
    hash.run(o.id, textHashOf(EMBEDDER_MODEL, `${o.text}\n${o.quote}`));
    for (const e of o.subjects) {
      link.run(o.id, e);
    }
    count += 1;
  }
  return count;
}

function indexEpisodes(
  db: Database,
  episodes: readonly Episode[],
  episodeRows: EpisodeRows
) {
  const episodeDay = insertInto(db, "episode_days", 2);
  for (const { day, episode } of episodeRows.days) {
    episodeDay.run(episode, day);
  }
  const episodePerson = insertInto(db, "episode_people", 2);
  for (const { episode, person } of episodeRows.people) {
    episodePerson.run(episode, person);
  }
  const hash = insertInto(db, "search_hashes", 2);
  const textRow = insertInto(db, "searched_texts", 3);
  for (const episode of episodes) {
    const words = episodeTextNow(episode);
    hash.run(episode.id, textHashOf(EMBEDDER_MODEL, words));
    textRow.run(episode.id, daysOf(episode)[0], words);
  }
}

function indexSummaries(db: Database, summaries: readonly HeldSummary[]) {
  const hash = insertInto(db, "search_hashes", 2);
  const textRow = insertInto(db, "searched_texts", 3);
  for (const summary of summaries) {
    const words = summaryTextOf(summary);
    hash.run(summary.ref, textHashOf(EMBEDDER_MODEL, words));
    textRow.run(summary.ref, localDate(summary.at), words);
  }
}

/**
 * Populates all projected search tables (`observations`, `search`, `units`, `unit_search`, `episode_days`,
 * `episode_people`, `searched_texts`, `search_hashes`). When `existingDb` is provided (`reindex()` full projection),
 * clears and repopulates projected tables inside the caller's transaction while preserving raw cursor tables; otherwise
 * resets `path` cleanly for standalone index builds.
 */
export function buildIndex(
  observations: Observation[],
  path: string,
  statusInputs: ObservationStatusInputs,
  units: IndexedUnit[] = [],
  _builtAt?: Date,
  episodes: Episode[] = [],
  summaries: HeldSummary[] = [],
  episodeRows: EpisodeRows = { days: [], people: [] },
  existingDb?: Database
) {
  const unique = new Map(observations.map((o) => [o.id, o]));
  const writeProjected = (target: Database) => {
    indexEpisodes(target, episodes, episodeRows);
    indexSummaries(target, summaries);
    indexObservations(target, [...unique.values()], statusInputs);
    indexUnits(target, units);
  };
  if (existingDb) {
    existingDb.run(
      "delete from units; delete from unit_search; delete from unit_topics; delete from unit_people; delete from observations; delete from search; delete from observation_subjects; delete from episode_days; delete from episode_people; delete from searched_texts; delete from search_hashes;"
    );
    writeProjected(existingDb);
    return unique.size;
  }
  const { db } = openMemoryStore(path, 30_000);
  try {
    db.transaction(() => {
      const tables = db
        .query<[string], []>(
          "select name from pragma_table_list where schema = 'main' and type in ('table', 'virtual') and name not like 'sqlite_%'"
        )
        .values();
      if (tables.length > 0) {
        db.run(tables.map(([t]) => `drop table if exists "${t}";`).join(""));
      }
      db.run(MEMORY_STORE_SCHEMA);
      db.run(`pragma user_version = ${MEMORY_STORE_VERSION}`);
      writeStateStamp(db, "db_id", crypto.randomUUID());
      writeProjected(db);
    }).immediate();
    db.run("pragma wal_checkpoint(truncate)");
    return unique.size;
  } finally {
    db.close(true);
  }
}

/**
 * Exposes searchable texts as a temporary SQLite view for `embedNew`, without loading them: all of them, or (a temp
 * table) only the units `units` names (those a reindex just wrote). Whole only when all of them, the index and every
 * source were read: only then may vectors of absent hashes go.
 */
export function readSearchedTexts(
  db: Database,
  units?: readonly string[]
): boolean {
  const hasIndex = existsSync(INDEX);
  if (hasIndex) {
    db.run("attach database ? as search_index", [`file:${INDEX}?mode=ro`]);
  }
  const unitRows = `select u.date as at, h.hash, ${UNIT_TEXT} as text from search_index.unit_search s join search_index.units u on u.id = s.id join search_index.search_hashes h on h.id = u.id`;
  if (units) {
    db.run("create temp table written_units (id text primary key)");
    const written = db.prepare(
      "insert or ignore into written_units values (?)"
    );
    for (const id of units) {
      written.run(id);
    }
    db.run(
      `create temp table searched as ${hasIndex ? `${unitRows} where u.id in (select id from written_units)` : "select null as at, null as hash, null as text where 0"}`
    );
    return false;
  }
  const indexed = hasIndex
    ? `select o.date as at, h.hash, ${OBSERVATION_TEXT} as text from search_index.observations o join search_index.search_hashes h on h.id = o.id where ${CURRENT}
      union all ${unitRows}
      union all select e.at, h.hash, e.text from search_index.searched_texts e join search_index.search_hashes h on h.id = e.id`
    : "select null as at, null as hash, null as text where 0";
  const wholePassages = readPassageTexts(db);
  db.run(
    `create temp view searched as ${indexed} union all select at, hash, text from passage_texts`
  );
  return hasIndex && wholePassages;
}

const episodeRowsOf = (
  episodes: readonly Episode[],
  files: readonly { day: string; id: string }[],
  refOf: (ref: string) => string
): EpisodeRows => {
  const dayFiles = Map.groupBy(files, (x) => x.id);
  return {
    days: episodes.flatMap((m) =>
      [...new Set(dayFiles.get(m.id)?.map((x) => x.day))].map((day) => ({
        day,
        episode: m.id,
      }))
    ),
    people: episodes.flatMap((m) =>
      [...new Set(m.people.map((p) => refOf(p.ref)))].map((person) => ({
        episode: m.id,
        person,
      }))
    ),
  };
};

const frozenStampOf = () =>
  JSON.stringify([
    hasAddOn("aboutMe"),
    hasAddOn("relationships"),
    hasAddOn("aboutMe") && hasAddOn("relationships")
      ? ""
      : readChangeStamp([PAGES]),
  ]);

/** Whether `truth/` has changed since the last `reindex()` (for `watch.ts` voice-unit resync). */
export function hasTruthChanged(path = INDEX): boolean {
  const current = String(newestIn(TRUTH));
  if (current === "0") {
    return false;
  }
  if (!existsSync(path)) {
    return true;
  }
  return withMemoryStore(
    (db) => readStateStamp(db, "truth_mtime") !== current,
    path
  );
}

function deleteUnitProjections(db: Database, ids: readonly string[]) {
  if (ids.length === 0) {
    return;
  }
  const json = JSON.stringify(ids);
  for (const [table, col] of [
    ["units", "id"],
    ["unit_search", "id"],
    ["unit_topics", "unit"],
    ["unit_people", "unit"],
    ["search_hashes", "id"],
  ]) {
    db.run(
      `delete from ${table} where ${col} in (select value from json_each(?))`,
      [json]
    );
  }
}

function deleteObsProjections(db: Database, ids: readonly string[]) {
  if (ids.length === 0) {
    return;
  }
  const json = JSON.stringify(ids);
  for (const [table, col] of [
    ["observations", "id"],
    ["search", "id"],
    ["observation_subjects", "observation"],
    ["search_hashes", "id"],
  ]) {
    db.run(
      `delete from ${table} where ${col} in (select value from json_each(?))`,
      [json]
    );
  }
}

function deleteEpisodeProjections(db: Database, ids: readonly string[]) {
  if (ids.length === 0) {
    return;
  }
  const json = JSON.stringify(ids);
  for (const [table, col] of [
    ["episode_days", "episode"],
    ["episode_people", "episode"],
    ["searched_texts", "id"],
    ["search_hashes", "id"],
  ]) {
    db.run(
      `delete from ${table} where ${col} in (select value from json_each(?))`,
      [json]
    );
  }
}

function readStatusInputsFromDb(db: Database, people: People) {
  const { corrections } = people;
  const live = new Set(
    db
      .query<{ id: string }, []>("select id from unit_lines where is_drop = 0")
      .all()
      .map((r) => r.id)
  );
  const extracted = db
    .query<{ raw_json: string }, []>(
      "select raw_json from extracted_lines order by seq"
    )
    .all()
    .map((r) => JSON.parse(r.raw_json) as Extracted);
  const supersessions = db
    .query<{ raw_json: string }, []>(
      "select raw_json from supersession_lines order by seq"
    )
    .all()
    .map((r) => JSON.parse(r.raw_json) as Supersession);
  const standing = standingReadings(extracted);
  const obsOrigins = db
    .query<
      { id: string; made_hash: string; made_run: string; unit: string },
      []
    >("select id, unit, made_run, made_hash from observation_lines")
    .all()
    .map((r) => ({
      id: r.id,
      madeBy: { run: r.made_run, unitHash: r.made_hash },
      unit: r.unit,
    }));
  const current = new Set(
    obsOrigins.flatMap((o) => (isCurrent({ live, standing }, o) ? [o.id] : []))
  );
  const computed: ObservationStatusInputs = {
    corrections,
    deleted: deletionsOf(corrections),
    live,
    retired: retiredBy([...supersessions, ...outdatedBy(corrections)], current),
    standing,
  };
  return forReaders(computed);
}

async function prepareProjectedObservations(
  db: Database,
  people: People,
  statusInputs: ObservationStatusInputs,
  full: boolean,
  obsSync: { obsIds: Set<string>; unitIds: Set<string> },
  unitsSync: { unitIds: Set<string> }
): Promise<
  | { full: true; shown: Observation[] }
  | { dirty: string[]; full: false; shown: Observation[] }
> {
  if (full) {
    const rawObs = db
      .query<{ raw_json: string }, []>(
        "select raw_json from observation_lines order by seq"
      )
      .all()
      .map((r) => JSON.parse(r.raw_json) as Observation);
    return {
      full: true,
      shown: await projectObservationsNow(
        shownOf(rawObs, statusInputs),
        people
      ),
    };
  }
  const affectedUnits = [
    ...new Set([...obsSync.unitIds, ...unitsSync.unitIds]),
  ];
  const byUnit =
    affectedUnits.length > 0
      ? db
          .query<{ id: string }, [string]>(
            "select id from observation_lines where unit in (select value from json_each(?))"
          )
          .all(JSON.stringify(affectedUnits))
          .map((r) => r.id)
      : [];
  const seedObs = new Set([...obsSync.obsIds, ...byUnit]);
  if (seedObs.size > 0) {
    for (const r of db
      .query<{ obs_id: string }, [string]>(
        "select obs_id from supersession_lines where by_id in (select value from json_each(?))"
      )
      .all(JSON.stringify([...seedObs]))) {
      seedObs.add(r.obs_id);
    }
  }
  const dirty = [...seedObs];
  const rawObs =
    dirty.length > 0
      ? db
          .query<{ raw_json: string }, [string]>(
            "select raw_json from observation_lines where id in (select value from json_each(?)) order by seq"
          )
          .all(JSON.stringify(dirty))
          .map((r) => JSON.parse(r.raw_json) as Observation)
      : [];
  return {
    dirty,
    full: false,
    shown: await projectObservationsNow(shownOf(rawObs, statusInputs), people),
  };
}

/**
 * Incrementally syncs `derived/memory/index.sqlite` (the one maintenance path): syncs changed raw JSONL files via
 * `file_cursors` (`unit_lines` + `unit_quotes`, `episode_lines`, `observation_lines` + `extracted_lines` +
 * `supersession_lines`) and refreshes only the projected search rows affected by file deltas or non-log inputs
 * (`peopleStampOf`, `verdicts.jsonl`, `corrections.jsonl`, frozen add-on state, conversation summaries).
 */
export async function reindex(path = INDEX) {
  const { db, rebuilt } = openMemoryStore(path, 30_000);
  try {
    const unitsSync = syncUnitsInDb(db);
    const epSync = syncEpisodesInDb(db);
    const obsSync = syncObservationsInDb(db);

    const verdictsScan = readLogSince(
      VERDICTS,
      readFileCursor(db, VERDICTS),
      Verdict
    );
    const peopleStamp = `${peopleStampOf()}/${JSON.stringify(readFileStamp(UNRESOLVED))}`;
    const frozenStamp = frozenStampOf();
    const summariesStamp = readChangeStamp([READ_REPLIES]);
    const truthMtime = String(newestIn(TRUTH));

    const prevPeople = readStateStamp(db, "people_stamp");
    const needsFullProject =
      rebuilt || prevPeople === undefined || prevPeople !== peopleStamp;
    const frozenChanged = readStateStamp(db, "frozen_stamp") !== frozenStamp;
    const verdictsChanged = verdictsScan.reset || verdictsScan.rows.length > 0;
    const summariesChanged =
      needsFullProject ||
      readStateStamp(db, "summaries_stamp") !== summariesStamp;
    const anyChanged =
      needsFullProject ||
      frozenChanged ||
      verdictsChanged ||
      summariesChanged ||
      unitsSync.changed ||
      epSync.changed ||
      obsSync.changed;
    if (!anyChanged) {
      return false;
    }

    const [people, verdicts, summaries] = await Promise.all([
      readPeople(),
      readVerdicts(),
      summariesChanged ? currentSummaries() : Promise.resolve(null),
    ]);
    const deleted = deletionsNow();
    const { corrections } = people;
    const obsDirty =
      needsFullProject || frozenChanged || obsSync.changed || unitsSync.changed;
    const statusInputs = obsDirty
      ? await readStatusInputsFromDb(db, people)
      : null;
    const projectedObs = statusInputs
      ? await prepareProjectedObservations(
          db,
          people,
          statusInputs,
          needsFullProject || frozenChanged,
          obsSync,
          unitsSync
        )
      : null;

    let obsCount = 0;
    let unitCount = 0;

    const liveUnitsFromDb = () =>
      db
        .query<{ raw_json: string }, []>(
          "select raw_json from unit_lines order by date, id"
        )
        .all()
        .map((r) => JSON.parse(r.raw_json) as Unit)
        .filter((u) => !deleted.refs.has(u.id));

    const applyFull = () => {
      const allUnits = liveUnitsFromDb();
      const epRows = db
        .query<{ day: string; id: string; raw_json: string }, []>(
          "select day, id, raw_json from episode_lines order by day, line_no"
        )
        .all();
      const standing = episodesNow(
        epRows.map((r) => JSON.parse(r.raw_json) as Episode),
        corrections
      ).toSorted((a, b) => daysOf(a)[0].localeCompare(daysOf(b)[0]));
      obsCount = buildIndex(
        projectedObs?.shown ?? [],
        path,
        statusInputs as ObservationStatusInputs,
        indexedOf(allUnits, people, verdicts),
        undefined,
        standing,
        summaries ?? [],
        episodeRowsOf(standing, epRows, people.refOf),
        db
      );
      unitCount = allUnits.length;
    };

    const applyIncremental = () => {
      if (verdictsScan.reset) {
        db.run(
          "delete from units; delete from unit_search; delete from unit_topics; delete from unit_people; delete from search_hashes where id in (select id from unit_lines);"
        );
        const allUnits = liveUnitsFromDb();
        indexUnits(db, indexedOf(allUnits, people, verdicts));
        unitCount = allUnits.length;
      } else if (unitsSync.changed || verdictsScan.rows.length > 0) {
        const dirtyUnits = [
          ...new Set([
            ...unitsSync.unitIds,
            ...verdictsScan.rows.map((v) => v.unit),
          ]),
        ];
        deleteUnitProjections(db, dirtyUnits);
        const rows = db
          .query<{ raw_json: string }, [string]>(
            "select raw_json from unit_lines where id in (select value from json_each(?))"
          )
          .all(JSON.stringify(dirtyUnits))
          .map((r) => JSON.parse(r.raw_json) as Unit)
          .filter((u) => !deleted.refs.has(u.id));
        indexUnits(db, indexedOf(rows, people, verdicts));
        unitCount = rows.length;
      }
      if (projectedObs && statusInputs) {
        if (projectedObs.full) {
          db.run(
            "delete from search_hashes where id in (select id from observations); delete from observations; delete from search; delete from observation_subjects;"
          );
        } else {
          deleteObsProjections(db, projectedObs.dirty);
        }
        obsCount = indexObservations(db, projectedObs.shown, statusInputs);
      }
      if (epSync.episodeIds.size > 0) {
        const ids = [...epSync.episodeIds];
        deleteEpisodeProjections(db, ids);
        const rows = db
          .query<{ day: string; id: string; raw_json: string }, [string]>(
            "select day, id, raw_json from episode_lines where id in (select value from json_each(?)) order by day, line_no"
          )
          .all(JSON.stringify(ids));
        const standing = episodesNow(
          rows.map((r) => JSON.parse(r.raw_json) as Episode),
          corrections
        ).toSorted((a, b) => daysOf(a)[0].localeCompare(daysOf(b)[0]));
        indexEpisodes(
          db,
          standing,
          episodeRowsOf(standing, rows, people.refOf)
        );
      }
      if (summaries !== null) {
        db.run(
          "delete from search_hashes where id in (select id from searched_texts where id not in (select distinct episode from episode_days)); delete from searched_texts where id not in (select distinct episode from episode_days);"
        );
        indexSummaries(db, summaries);
      }
    };

    db.transaction(() => {
      if (needsFullProject && projectedObs && statusInputs && summaries) {
        applyFull();
      } else {
        applyIncremental();
      }

      // 5. Advance verdicts cursor & non-log state stamps atomically with projected updates
      if (verdictsScan.cursor) {
        writeFileCursor(db, VERDICTS, verdictsScan.cursor);
      } else {
        deleteFileCursor(db, VERDICTS);
      }
      writeStateStamp(db, "people_stamp", peopleStamp);
      writeStateStamp(db, "frozen_stamp", frozenStamp);
      writeStateStamp(db, "summaries_stamp", summariesStamp);
      writeStateStamp(db, "truth_mtime", truthMtime);
    }).immediate();

    console.error(
      `${obsCount} observations and ${unitCount} units indexed in ${path}`
    );
    return true;
  } finally {
    db.close(true);
  }
}
