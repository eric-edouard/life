import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import { isSectionOn } from "../../core/add-ons";
import { EMBEDDER_MODEL, textHashOf } from "../../core/embedder";
import { readChangeStamp } from "../../core/file-stamp";
import { newestIn, readJson } from "../../core/files";
import { sqliteAttachPath } from "../../core/platform";
import type { Observation } from "../../records/observation";
import type { Unit } from "../../records/unit";
import { Verdict } from "../../records/verdict";
import { readCaughtUpStore, storeFiles } from "../../voice-server/voice-store";
import { deletionsNow } from "../corrections/corrections";
import type { ObservationStatusInputs } from "../corrections/status-folds";
import {
  isCitedOnlyByFrozen,
  observationStatusOf,
} from "../corrections/status-folds";
import { OWNER, TRUTH } from "../identity/read-truth";
import { syncAnsweredChecksInDb } from "../index/answered-checks";
import { hydrateObservationsInDb } from "../index/memory-reads";
import {
  openMemoryStore,
  syncCorrectionRefsInDb,
  syncEpisodesInDb,
  syncObservationsInDb,
  syncUnitsInDb,
  syncUnresolvedInDb,
} from "../index/memory-store";
import { frozenOnlyOf } from "../pages/page-format";
import { hasFrozen, readParsedPages } from "../pages/status-inputs";
import type { HeldSummary } from "../people/conversation-summaries";
import {
  readSummaryValidationStamp,
  summaryTextOf,
} from "../people/conversation-summaries";
import type { LifeNamedTurn } from "../people/life-named-turns";
import { readLifeNamedTurns } from "../people/life-named-turns";
import { projectObservationsNow } from "../people/people-reads";
import { readDirectoryStamp } from "../people/people-stamp";
import { onlyHisWithOf } from "../people/person-units";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { lidPhonesNow } from "../people/who";
import {
  INDEX,
  PAGES,
  READ_REPLIES,
  VERDICTS,
  VOICE_TRUTH_STAMP,
} from "../store/memory-paths";
import {
  advanceCursor,
  IN,
  idsOf,
  peekFile,
  rawRowsOf,
  readProjectionStamp,
  writeProjectionStamp,
} from "../store/projection";
import { localDate } from "../time/zone-store";
import { preparePassageTexts } from "../units/passage-writer";
import { kindOf, listening } from "../units/sources";
import { unitNow } from "../units/unit-now";
import type { Verdicts } from "../units/unit-verdicts";
import { readVerdicts, verdictOf } from "../units/unit-verdicts";
import { deleteRows, projectEpisodes } from "./episode-index-sync";
import type { DirtySet } from "./index-dirty";
import {
  changedPeopleOf,
  dirtySetOf,
  MAX_DIRTY_PEOPLE,
  personEntriesOf,
  wholeSetOf,
  writePersonEntries,
} from "./index-dirty";
import { CURRENT, OBSERVATION_TEXT, UNIT_TEXT } from "./index-rows";
import {
  readSummaryIndexWork,
  SUMMARY_VALIDATION_STAMP,
} from "./summary-index-work";

export type { EpisodeRows } from "./episode-index-sync";
export { indexEpisodes } from "./episode-index-sync";
export { indexScreenWordRowsInBackground } from "./screen-words-index";

// LIFE_STATE_DIR/memory/index.sqlite: the one incremental maintenance path (`reindex`), the row writers `buildIndex` (test-data) shares,
// `hasTruthChanged` (watcher voice-unit resync on truth/ edit), and `readSearchedTexts` (for `embedNew`).

/** The supersession that retired `o`, if any (`observationStatusOf`). */
function retirement(o: Observation, statusInputs: ObservationStatusInputs) {
  const s = observationStatusOf(o, statusInputs);
  return s.state === "retired" ? s : null;
}

/** A unit and its verdict, as the index holds them. */
export interface UnitWithVerdict {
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
      kindOf(unit.source) === "chat" && now.people.every((p) => p === OWNER)
        ? onlyHisWithOf(
            {
              chat: unit.key,
              chatName: unit.title === unit.key ? null : unit.title,
              source: unit.source,
            },
            people.resolve
          )
        : undefined;
    return {
      unit:
        typeof withThem === "string" && withThem !== ""
          ? { ...now, people: [...now.people, withThem] }
          : now,
      verdict: verdictOf(verdicts, unit),
    };
  });

/** `insert or ignore` into `db`'s `table` of `n` columns. */
const insertInto = (db: Database, table: string, n: number) =>
  db.prepare(
    `insert or ignore into ${table} values (${Array.from({ length: n }, () => "?").join(", ")})`
  );

/** The units' rows: titles, a chapter's or repo-day's summary, the topics of their verdicts, their people. */
export function indexUnits(db: Database, units: UnitWithVerdict[]) {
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

export function indexObservations(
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

export function indexSummaries(
  db: Database,
  summaries: readonly HeldSummary[]
) {
  const hash = insertInto(db, "search_hashes", 2);
  const textRow = insertInto(db, "searched_texts", 3);
  for (const summary of summaries) {
    const words = summaryTextOf(summary);
    hash.run(summary.ref, textHashOf(EMBEDDER_MODEL, words));
    textRow.run(summary.ref, localDate(summary.at), words);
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
    db.run("attach database ? as search_index", [sqliteAttachPath(INDEX)]);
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
  const wholePassages = preparePassageTexts(db);
  db.run(
    `create temp view searched as ${indexed} union all select at, hash, text from passage_texts`
  );
  return hasIndex && wholePassages;
}

/** Whether `truth/` has changed since the last full voice-unit sync; search reindexing cannot consume it. */
export function hasTruthChanged(): boolean {
  const current = String(newestIn(TRUTH));
  if (current === "0") {
    return false;
  }
  return readJson<string>(VOICE_TRUTH_STAMP) !== current;
}

/** The page section switches the frozen-only set hangs on (`isSectionOn`): one flipping re-projects every observation. */
const frozenSwitchesOf = () =>
  JSON.stringify([isSectionOn("views"), isSectionOn("between_us")]);

/**
 * `frozen_only` as the pages make it now (`frozenOnlyOf`, only while an add-on is off; with all on, none) and the ids
 * whose membership changed; `write` stores it, in the caller's transaction (with the projection and its stamp).
 */
async function readFrozenOnly(db: Database) {
  const now = hasFrozen()
    ? frozenOnlyOf(await readParsedPages())
    : new Set<string>();
  const before = new Set(
    idsOf(db, "select observation as id from frozen_only")
  );
  return {
    changed: [...now, ...before].filter((id) => now.has(id) !== before.has(id)),
    now,
    write: () => {
      db.run("delete from frozen_only");
      const ins = db.query("insert into frozen_only values (?)");
      for (const id of now) {
        ins.run(id);
      }
    },
  };
}

const PROJECTED = [
  "units",
  "unit_search",
  "unit_topics",
  "unit_people",
  "observations",
  "search",
  "observation_subjects",
  "episode_days",
  "episode_people",
  "search_hashes",
];

const LIFE_NAMED_STAMP = "life_named_stamp";

/** What `life_named_turns` is made from: the guesses and the feed's cursor (its value: an empty poll rewrites the file). */
const lifeNamedStampNow = () =>
  `${readChangeStamp([READ_REPLIES])} ${readJson<{ cursor?: string }>(storeFiles().cursor)?.cursor ?? ""}`;

/** The turns named by Life now; none with no voice source, null while the voice store can't be read (keep the table). */
function readNamedRows(people: People) {
  if (!listening()) {
    return [];
  }
  try {
    return readCaughtUpStore((store) => readLifeNamedTurns(store, people));
  } catch {
    return null;
  }
}

function writeNamedRows(db: Database, rows: LifeNamedTurn[]) {
  db.run("delete from life_named_turns");
  const insert = db.query(
    "insert or replace into life_named_turns (ref, at, unit, person, by_life) values (?, ?, ?, ?, ?)"
  );
  for (const n of rows) {
    insert.run(n.ref, n.at, n.unit, n.person, n.byLife ? 1 : 0);
  }
}

/** What the index was built over, beside its cursors: one moving re-projects what hangs on it. */
const stampsNow = (lids: Map<string, string>) => ({
  directory_stamp: readDirectoryStamp(lids),
  frozen_switches: frozenSwitchesOf(),
  pages_stamp: hasFrozen() ? readChangeStamp([PAGES]) : "",
  [LIFE_NAMED_STAMP]: lifeNamedStampNow(),
  summaries_stamp: readChangeStamp([READ_REPLIES]),
  [SUMMARY_VALIDATION_STAMP]: readSummaryValidationStamp(),
  truth_mtime: String(newestIn(TRUTH)),
});

/** What this pass has to do: the stamps now and which moved, whether the store is new, ids wait, verdicts were read; idle: none. */
function readPass(
  db: Database,
  rebuilt: boolean,
  verdicts: { reset: boolean; rows: readonly unknown[] },
  lids: Map<string, string>
) {
  const stamps = stampsNow(lids);
  const moved = new Set(
    Object.entries(stamps).flatMap(([k, v]) =>
      readProjectionStamp(db, k) === v ? [] : [k]
    )
  );
  const isFirst =
    rebuilt || readProjectionStamp(db, "frozen_switches") === undefined;
  const hasDirty = db.query("select 1 from index_dirty limit 1").get() !== null;
  const hasVerdicts = verdicts.reset || verdicts.rows.length > 0;
  return {
    hasDirty,
    isFirst,
    isIdle: !(isFirst || hasDirty || hasVerdicts || moved.size > 0),
    moved,
    stamps,
  };
}

/** The units whose verdicts were read since: every one when the verdicts file was rewritten. */
const verdictUnitsOf = (
  db: Database,
  scan: { reset: boolean; rows: readonly Verdict[] }
) =>
  scan.reset
    ? idsOf(db, "select id from unit_lines")
    : scan.rows.map((v) => v.unit);

/** The dirty set's rows as they read now: its live units, its observations as shown with their status (async: people). */
async function readProjection(
  db: Database,
  dirty: DirtySet,
  people: People,
  frozenNow?: ReadonlySet<string>
) {
  const deleted = deletionsNow();
  const units =
    dirty.units.size > 0
      ? rawRowsOf<Unit>(
          db,
          `select raw_json from unit_lines where id ${IN} order by date, id`,
          JSON.stringify([...dirty.units])
        ).filter((u) => !deleted.refs.has(u.id))
      : [];
  const observationIds =
    dirty.observations.size > 0 ? JSON.stringify([...dirty.observations]) : "";
  const raw =
    dirty.observations.size > 0
      ? rawRowsOf<Observation>(
          db,
          `select raw_json from observation_lines where id ${IN} order by seq`,
          observationIds
        )
      : [];
  const hydrated = hydrateObservationsInDb(db, raw, people);
  const statusInputs = {
    ...hydrated.statusInputs,
    frozenOnly: frozenNow
      ? new Set([...dirty.observations].filter((id) => frozenNow.has(id)))
      : dirty.observations.size > 0
        ? new Set(
            idsOf(
              db,
              `select observation as id from frozen_only where observation ${IN}`,
              observationIds
            )
          )
        : new Set<string>(),
  };
  return {
    observations:
      hydrated.shown.length > 0
        ? await projectObservationsNow(hydrated.shown, people)
        : [],
    statusInputs,
    units,
    verdicts: units.length > 0 ? readVerdicts() : new Map(),
  };
}

/** Replaces every summary's row (the rows of `searched_texts` no episode holds), in the caller's transaction. */
function writeSummaries(db: Database, summaries: readonly HeldSummary[]) {
  db.run(
    "delete from search_hashes where id in (select id from searched_texts where id not in (select distinct episode from episode_days)); delete from searched_texts where id not in (select distinct episode from episode_days);"
  );
  indexSummaries(db, summaries);
}

/** Replaces the dirty set's projected rows (every projected table, on a full pass), in the caller's transaction. */
function writeProjection(
  db: Database,
  dirty: DirtySet,
  read: Awaited<ReturnType<typeof readProjection>>,
  full: boolean,
  people: People
) {
  if (full) {
    for (const table of [...PROJECTED, "searched_texts"]) {
      db.run(`delete from ${table}`);
    }
  } else {
    deleteRows(
      db,
      [...dirty.units],
      [
        ["units", "id"],
        ["unit_search", "id"],
        ["unit_topics", "unit"],
        ["unit_people", "unit"],
        ["search_hashes", "id"],
      ]
    );
    deleteRows(
      db,
      [...dirty.observations],
      [
        ["observations", "id"],
        ["search", "id"],
        ["observation_subjects", "observation"],
        ["search_hashes", "id"],
      ]
    );
  }
  indexUnits(db, indexedOf(read.units, people, read.verdicts));
  indexObservations(db, read.observations, read.statusInputs);
  projectEpisodes(db, [...dirty.episodes], people.corrections, people.refOf);
}

/**
 * Incrementally syncs `LIFE_STATE_DIR/memory/index.sqlite` (the one maintenance path): the engine's cursors bring the raw
 * tables up to the files (units, episodes, observations, his corrections and answers, unresolved names), each sync
 * leaving what it touched in `index_dirty`, and only those rows are re-projected, with the verdicts read since, the
 * rows of each person whose directory entry changed (`person_digests`) and the observations whose frozen-only
 * membership moved. A full re-projection only on a true fold change: a new store, an add-on switch, or more than
 * `MAX_DIRTY_PEOPLE` changed people. Whether anything was written.
 */
export async function reindex(path = INDEX) {
  const { db, rebuilt } = openMemoryStore(path, 30_000);
  try {
    syncUnitsInDb(db);
    syncEpisodesInDb(db);
    syncObservationsInDb(db);
    syncCorrectionRefsInDb(db);
    syncAnsweredChecksInDb(db);
    syncUnresolvedInDb(db);
    const verdictsScan = peekFile(db, VERDICTS, Verdict);
    const lids = lidPhonesNow();
    const pass = readPass(db, rebuilt, verdictsScan, lids);
    if (pass.isIdle) {
      return false;
    }
    const people = await readPeople();
    const entries =
      pass.isFirst || pass.hasDirty || pass.moved.has("directory_stamp")
        ? personEntriesOf(people, lids)
        : undefined;
    const changedPeople = entries
      ? changedPeopleOf(db, entries)
      : new Map<string, { handles: string[]; names: string[] }>();
    const full =
      pass.isFirst ||
      pass.moved.has("frozen_switches") ||
      changedPeople.size > MAX_DIRTY_PEOPLE;
    const frozen =
      full || pass.moved.has("pages_stamp")
        ? await readFrozenOnly(db)
        : undefined;
    const dirty = full
      ? wholeSetOf(db)
      : dirtySetOf(
          db,
          {
            observations: frozen?.changed ?? [],
            units: verdictUnitsOf(db, verdictsScan),
          },
          changedPeople
        );
    const read = await readProjection(db, dirty, people, frozen?.now);
    const summaryWork =
      full ||
      pass.moved.has("summaries_stamp") ||
      pass.moved.has(SUMMARY_VALIDATION_STAMP)
        ? await readSummaryIndexWork(db, full)
        : null;
    const named = readNamedRows(people);
    if (!named) {
      // Never matches: the next pass tries again.
      (pass.stamps as Record<string, string>)[LIFE_NAMED_STAMP] = "";
    }
    db.transaction(() => {
      if (named) {
        writeNamedRows(db, named);
      }
      frozen?.write();
      writeProjection(db, dirty, read, full, people);
      if (summaryWork?.summaries) {
        writeSummaries(db, summaryWork.summaries);
      }
      summaryWork?.advance();
      if (entries) {
        if (full) {
          db.run("delete from person_digests");
        }
        writePersonEntries(
          db,
          entries,
          full ? entries.keys() : changedPeople.keys()
        );
      }
      db.run("delete from index_dirty where seq <= ?", [dirty.lastSeq]);
      advanceCursor(db, VERDICTS, verdictsScan.cursor);
      for (const [k, v] of Object.entries(pass.stamps)) {
        writeProjectionStamp(db, k, v);
      }
    }).immediate();
    process.stderr.write(
      `${read.observations.length} observations and ${read.units.length} units indexed in ${path}\n`
    );
    return true;
  } finally {
    db.close(true);
  }
}

export { embedNew, embedderNow } from "./vectors";
