import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { clock } from "../core/clock";
import { EMBEDDER_MODEL, textHashOf } from "../core/embedder";
import { newestIn } from "../core/files";
import { openReadOnly, openWritable } from "../core/sqlite";
import type { Episode } from "../records/episode";
import type { Observation } from "../records/observation";
import type { Unit } from "../records/unit";
import type { Verdict } from "../records/verdict";
import { COMPLAINTS } from "./complaint-record";
import {
  currentSummaries,
  type HeldSummary,
  summaryTextOf,
} from "./conversation-summaries";
import { DECISIONS } from "./decisions/agent-question-lines";
import { ICON_PICKS } from "./icon-picks";
import {
  CURRENT,
  episodeTextNow,
  OBSERVATION_TEXT,
  UNIT_TEXT,
} from "./index-rows";
import { INSTRUCTIONS } from "./instructions";
import {
  APPOINTMENT_EVENTS,
  APPOINTMENTS,
  daysOf,
  episodesWhere,
  FILES,
  INDEX,
  isCitedOnlyByFrozen,
  LEDGER,
  MEMORY,
  type ObservationStatusInputs,
  observationStatusOf,
  PUBLICATIONS,
  readEpisodeFiles,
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
import { TOLD_LIFE } from "./told-life";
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
create table episode_days (episode text, day text, primary key (episode, day));
create table episode_people (episode text, person text, primary key (episode, person));
create index episode_people_person on episode_people (person);
create table rebuilt (at text);`;

/** The supersession that retired `o`, if any (`observationStatusOf`). */
function retirement(o: Observation, statusInputs: ObservationStatusInputs) {
  const s = observationStatusOf(o, statusInputs);
  return s.state === "retired" ? s : null;
}

/** Where each standing episode lives (`episode_days`: each day file holding a line of it) and who it is with as of today (`episode_people`). */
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
  episodeRows: EpisodeRows = { days: [], people: [] }
) {
  const unique = new Map(observations.map((o) => [o.id, o]));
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
    const episodeDay = insertInto(db, "episode_days", 2);
    for (const { day, episode } of episodeRows.days) {
      episodeDay.run(episode, day);
    }
    const episodePerson = insertInto(db, "episode_people", 2);
    for (const { episode, person } of episodeRows.people) {
      episodePerson.run(episode, person);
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
      // What only a section whose add-on is off cites stays out of the index, which every reader goes by.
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
    }
    indexUnits(db, units);
  });
  return unique.size;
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
    // A table, not a view: a few written units, so `embedNew`'s two reads of it cost one scan of the units' search.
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

/**
 * The episode rows: each standing episode on every day file holding a line of it (its earlier lines add their units),
 * people or none; and its people as its latest line has them (`episodesNow`), read as of today. Pure.
 */
const episodeRowsOf = (
  episodes: readonly Episode[],
  files: readonly { day: string; line: Pick<Episode, "id"> }[],
  refOf: (ref: string) => string
): EpisodeRows => {
  const dayFiles = Map.groupBy(files, (x) => x.line.id);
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
    episodeRowsOf(episodes, await readEpisodeFiles(), people.refOf)
  );
  // On stderr: the app reads a command's stdout as its answer, and the first command after an update may rebuild.
  console.error(
    `${n} observations and ${units.length} units indexed in ${INDEX}`
  );
}

/**
 * Rewrites the rows of `units` alone, units the watcher wrote (`syncVoiceUnits`): the observations on them stand as
 * they did, so the full rebuild's rows hold. A unit that went, or that a code rule dropped or took back, takes the full
 * `reindex`.
 */
export async function reindexUnits(units: Unit[], path = INDEX) {
  const [people, verdicts] = await Promise.all([readPeople(), readVerdicts()]);
  const ids = JSON.stringify(units.map((u) => u.id));
  writeIndex(path, (db) => {
    for (const [table, id] of [
      ["units", "id"],
      ["unit_search", "id"],
      ["unit_topics", "unit"],
      ["unit_people", "unit"],
      ["search_hashes", "id"],
    ]) {
      db.run(
        `delete from ${table} where ${id} in (select value from json_each(?))`,
        [ids]
      );
    }
    indexUnits(db, indexedOf(units, people, verdicts));
  });
}

/**
 * Entries under `memory/` that `reindex()` never reads (or that the watcher maintains itself): writing them must not
 * trigger a full rebuild under the lock. Kept as a skip list rather than an allowlist so a new indexed file under
 * `memory/` cannot be missed.
 */
const NOT_INDEXED = [
  "units",
  "episodes",
  basename(APPOINTMENTS),
  basename(APPOINTMENT_EVENTS),
  basename(COMPLAINTS),
  basename(DECISIONS),
  basename(FILES),
  basename(INSTRUCTIONS),
  basename(LEDGER),
  basename(ICON_PICKS),
  basename(PUBLICATIONS),
  basename(TOLD_LIFE),
];

/**
 * What changed since the full rebuild's reads began (its `rebuilt` row), so a correction is searchable within the
 * minute: `truth` (a file under truth/ newer: the voice units carry its names, so they are built again too), `index`
 * (any other file under memory/ newer, `NOT_INDEXED` aside; or no index, or one from before the row), or null. A
 * superset of what the rebuild reads: a list of its inputs would drift.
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
      // One built before where each episode lives was its own table (`readEpisodesWith`, `readEpisode`).
      db.query("select day from episode_days limit 0").all();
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
  return !rebuilt || newestIn(MEMORY, NOT_INDEXED) > at ? "index" : null;
}
