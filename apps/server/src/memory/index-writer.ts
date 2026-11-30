import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { clock } from "../core/clock";
import { EMBEDDER_MODEL, textHashOf } from "../core/embedder";
import { newestIn } from "../core/files";
import { openReadOnly, openWritable } from "../core/sqlite";
import type { Episode } from "../records/episode";
import type { Observation } from "../records/observation";
import type { Unit, Verdict } from "../records/unit";
import {
  currentSummaries,
  type HeldSummary,
  summaryTextOf,
} from "./conversation-summaries";
import {
  type Deletions,
  type Dependents,
  isCut,
  isGone,
  isObservationDeleted,
} from "./deletions";
import {
  CURRENT,
  episodeTextNow,
  OBSERVATION_TEXT,
  UNIT_TEXT,
} from "./index-rows";
import {
  daysOf,
  deletionsNow,
  episodesWhere,
  INDEX,
  isCitedOnlyByFrozen,
  MEMORY,
  type ObservationStatusInputs,
  observationStatusOf,
  readEpisodeFiles,
  readObservations,
  readUnits,
  readVerdicts,
  type Verdicts,
  verdictOf,
} from "./memory-files";
import { readPassageTexts } from "./passages";
import { onlyHisWithOf } from "./person-units";
import { OWNER, TRUTH } from "./read-truth";
import { kindOf } from "./sources";
import { forReaders } from "./status-inputs";
import { isFrozen } from "./units";
import { observationsNow, type People, readPeople, unitNow } from "./who";
import { localDate } from "./zones";

// derived/memory/index.sqlite: the one writer of the index the read path reads (`buildIndex`, `reindex`,
// `reindexUnits`), when it is stale (`readStaleness`), and every text `search` ranks by meaning (`readSearchedTexts`).

const FTS = "tokenize = 'unicode61 remove_diacritics 2'";
const INDEX_SCHEMA = `
create table observations (
  id text primary key, unit text, date text, at text, type text, area text, importance integer, confidence real,
  speaker text, channel text, ref text, text text, quote text, valid_from text, valid_to text, "when" text,
  superseded_by text);
create virtual table search using fts5(id unindexed, text, quote, ${FTS});
create table observation_subjects (observation text, subject text, primary key (observation, subject));
create index observation_subjects_subject on observation_subjects (subject);
create table units (
  id text primary key, date text, source text, title text, importance integer, type text, area text, topics text,
  items integer, chat text);
create index units_date on units (date);
create virtual table unit_search using fts5(id unindexed, title, summary, topics, ${FTS});
create table unit_topics (unit text, topic text, primary key (unit, topic));
create table unit_people (unit text, person text, primary key (unit, person));
create index unit_people_person on unit_people (person);
create index unit_topics_topic on unit_topics (topic);
create table search_hashes (id text primary key, hash text not null);
create table searched_texts (id text primary key, at text, text text);
create table episode_people (episode text, person text, day text, primary key (episode, person, day));
create index episode_people_person on episode_people (person);
create table rebuilt (at text);`;

/** `episode_people`'s rows: who a standing episode is with as of today, once for each day file holding a line of it. */
interface EpisodePerson {
  day: string;
  episode: string;
  person: string;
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

/**
 * Writes the index at `path` in one write-ahead-log transaction, so a reader holding the file keeps the old rows until
 * the commit and sees the new ones after it; a write waits for another to commit.
 */
function writeIndex(path: string, write: (db: Database) => void) {
  const db = openWritable(path, 30_000);
  try {
    db.transaction(() => write(db)).immediate();
  } finally {
    // `true`: every statement is finalized first, so the file is let go (and its log checkpointed) at once.
    db.close(true);
  }
}

/** The units' rows: titles, a chapter's or repo-day's summary, the topics of their verdicts, their people. */
function indexUnits(db: Database, units: IndexedUnit[], deleted: Deletions) {
  const unitRow = insertInto(db, "units", 10);
  const unitText = insertInto(db, "unit_search", 4);
  const unitTopic = insertInto(db, "unit_topics", 2);
  const unitPerson = insertInto(db, "unit_people", 2);
  const hash = insertInto(db, "search_hashes", 2);
  for (const { unit: u, verdict: v } of units) {
    if (
      isGone(u.id, deleted) ||
      deleted.oldHashes.has(u.hash) ||
      (isFrozen(u) &&
        u.refs.some((ref) => isGone(ref, deleted) || isCut(ref, deleted)))
    ) {
      continue;
    }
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

/**
 * derived/memory/index.sqlite, rebuilt from scratch (`writeIndex`): observations (with the observation that replaced
 * each retired one, and its end date), full-text search over observations and quotes, who each is about; the units (`indexUnits`), so
 * today's material is searchable before the nightly pass; and `rebuilt`, when its reads began (`readStaleness`).
 */
export function buildIndex(
  observations: Observation[],
  path: string,
  statusInputs: ObservationStatusInputs,
  units: IndexedUnit[] = [],
  builtAt = clock(),
  episodes: Episode[] = [],
  summaries: HeldSummary[] = [],
  episodePeople: EpisodePerson[] = []
) {
  const unique = new Map(observations.map((o) => [o.id, o]));
  const status = {
    ...statusInputs,
    deleted: statusInputs.deleted ?? deletionsNow(),
  };
  writeIndex(path, (db) => {
    // Every table the file holds, whatever schema built it (a virtual table takes its shadow tables along).
    const tables = db
      .query<[string], []>(
        "select name from pragma_table_list where schema = 'main' and type in ('table', 'virtual') and name not like 'sqlite_%'"
      )
      .values();
    db.run(tables.map(([t]) => `drop table "${t}";`).join("") + INDEX_SCHEMA);
    db.run("insert into rebuilt values (?)", [builtAt.toISOString()]);
    const row = insertInto(db, "observations", 17);
    const text = insertInto(db, "search", 3);
    const link = insertInto(db, "observation_subjects", 2);
    const hash = insertInto(db, "search_hashes", 2);
    const textRow = insertInto(db, "searched_texts", 3);
    const episodePerson = insertInto(db, "episode_people", 3);
    for (const { day, episode, person } of episodePeople) {
      episodePerson.run(episode, person, day);
    }
    for (const episode of episodes) {
      const words = episodeTextNow(episode);
      hash.run(episode.id, textHashOf(EMBEDDER_MODEL, words));
      textRow.run(episode.id, daysOf(episode)[0], words);
    }
    // A conversation summary is found by the ref of the turn it starts at, the one that opens it.
    for (const summary of summaries) {
      const words = summaryTextOf(summary);
      hash.run(summary.ref, textHashOf(EMBEDDER_MODEL, words));
      textRow.run(summary.ref, localDate(summary.at), words);
    }
    for (const o of unique.values()) {
      const standing = observationStatusOf(o, status);
      if (standing.state === "deleted" || isCitedOnlyByFrozen(o, status)) {
        continue;
      }
      const retired = standing.state === "retired" ? standing : null;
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
    }
    indexUnits(db, units, status.deleted);
  });
  return unique.size;
}

/**
 * Exposes searchable texts as a temporary SQLite view for `embedNew`, without loading them. Whole only when the
 * index and every source were read: only then may vectors of absent hashes go.
 */
export function readSearchedTexts(db: Database): boolean {
  const hasIndex = existsSync(INDEX);
  let indexed = "select null as at, null as hash, null as text where 0";
  if (hasIndex) {
    db.run("attach database ? as search_index", [`file:${INDEX}?mode=ro`]);
    indexed = `select o.date as at, h.hash, ${OBSERVATION_TEXT} as text from search_index.observations o join search_index.search_hashes h on h.id = o.id where ${CURRENT}
      union all select u.date as at, h.hash, ${UNIT_TEXT} as text from search_index.unit_search s join search_index.units u on u.id = s.id join search_index.search_hashes h on h.id = u.id
      union all select e.at, h.hash, e.text from search_index.searched_texts e join search_index.search_hashes h on h.id = e.id`;
  }
  const wholePassages = readPassageTexts(db);
  db.run(
    `create temp view searched as ${indexed} union all select at, hash, text from passage_texts`
  );
  return hasIndex && wholePassages;
}

/**
 * `episode_people`: each standing episode's people as its latest line has them (`episodesNow`), read as of today, on
 * every day file holding a line of it (its earlier lines add their units). Pure.
 */
const episodePeopleOf = (
  episodes: readonly Episode[],
  files: readonly { day: string; line: Pick<Episode, "id"> }[],
  refOf: (ref: string) => string
): EpisodePerson[] => {
  const days = Map.groupBy(files, (x) => x.line.id);
  return episodes.flatMap((m) =>
    [...new Set(days.get(m.id)?.map((x) => x.day))].flatMap((day) =>
      m.people.map((p) => ({ day, episode: m.id, person: refOf(p.ref) }))
    )
  );
};

/** Rebuilds the index from the ledger and the units; what the owner said is wrong or unimportant is not searchable. */
export async function reindex() {
  const at = clock();
  const [people, verdicts] = await Promise.all([readPeople(), readVerdicts()]);
  const units = indexedOf(await readUnits(), people, verdicts);
  const { observations, statusInputs: computed } =
    await observationsNow(people);
  const statusInputs = await forReaders(computed);
  const episodes = await episodesWhere(() => true);
  const n = buildIndex(
    observations,
    INDEX,
    statusInputs,
    units,
    at,
    episodes,
    await currentSummaries(),
    episodePeopleOf(episodes, await readEpisodeFiles(), people.refOf)
  );
  // On stderr: the app reads a command's stdout as its answer, and the first command after an update may rebuild.
  console.error(
    `${n} observations and ${units.length} units indexed in ${INDEX}`
  );
}

/**
 * Every table keyed by a unit's or an observation's id: the rows themselves, their search tables, and their hashes.
 */
const ID_TABLES: (readonly [table: string, column: string])[] = [
  ["units", "id"],
  ["unit_search", "id"],
  ["unit_topics", "unit"],
  ["unit_people", "unit"],
  ["observations", "id"],
  ["search", "id"],
  ["observation_subjects", "observation"],
  ["search_hashes", "id"],
];

/** Drops `db`'s rows for `ids`, matched as one JSON array. */
function dropRows(db: Database, ids: readonly string[]) {
  const json = JSON.stringify(ids);
  for (const [table, column] of ID_TABLES) {
    db.run(
      `delete from ${table} where ${column} in (select value from json_each(?))`,
      [json]
    );
  }
}

/**
 * Refreshes the written units and removes stale rows a deletion reached. Recheck candidate facts against the
 * correction: a frozen chapter keeps its hash, so facts from its other turns keep their indexed words.
 */
export async function reindexUnits(
  units: Unit[],
  path = INDEX,
  reaches?: Pick<Dependents, "units" | "facts">
) {
  const [people, verdicts] = await Promise.all([readPeople(), readVerdicts()]);
  const facts = new Set(reaches?.facts);
  const observations = facts.size ? await readObservations() : [];
  writeIndex(path, (db) => {
    const deleted = deletionsNow();
    dropRows(db, [
      ...units.map((u) => u.id),
      ...(reaches?.units ?? []),
      ...observations
        .filter((o) => facts.has(o.id) && isObservationDeleted(o, deleted))
        .map((o) => o.id),
    ]);
    indexUnits(db, indexedOf(units, people, verdicts), deleted);
  });
}

/**
 * What changed since the full rebuild's reads began (its `rebuilt` row), so a correction is searchable within the
 * minute: `truth` (a file under truth/ newer: the voice units carry its names, so they are built again too), `index`
 * (any other file under memory/ newer: `units/`, `episodes/` and `files.jsonl` aside; or no index, or one from before
 * the row), or null. A superset of what the rebuild reads: a list of its inputs would drift. `units/` and `episodes/`
 * are the watcher's own writes; `files.jsonl` is the one input left out because it arrives with every message carrying
 * a file and no rebuild opens it, so it alone would owe whole rebuilds all day.
 */
export function readStaleness(path = INDEX): "truth" | "index" | null {
  let rebuilt: string | undefined;
  try {
    const db = openReadOnly(path);
    try {
      rebuilt = db
        .query<{ at: string }, []>("select at from rebuilt")
        .get()?.at;
      // An index without stored search texts and hashes must rebuild even when its inputs did not change.
      db.query("select id from search_hashes limit 0").all();
      db.query("select id from searched_texts limit 0").all();
      // One built before the table of who an observation is about took its name.
      db.query("select subject from observation_subjects limit 0").all();
      // One built before the units held their items a day (`source-use.ts`).
      db.query("select items from units limit 0").all();
      // One built before the units held their chat's key (`readChatsTitled`).
      db.query("select chat from units limit 0").all();
      // One built before a person's episodes were indexed (`readEpisodesWith`).
      db.query("select episode from episode_people limit 0").all();
    } finally {
      db.close();
    }
  } catch {
    return "index";
  }
  const at = rebuilt ? Date.parse(rebuilt) : 0;
  if (newestIn(TRUTH) > at) {
    return "truth";
  }
  // `files.jsonl`: it grows on every message carrying a file, and no rebuild reads it, so it never owes one.
  return !rebuilt || newestIn(MEMORY, ["units", "episodes", "files.jsonl"]) > at
    ? "index"
    : null;
}
