import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NO_DELETIONS } from "@life/server/src/memory/corrections/deletions";
import { readAnsweredCorrectionsPage } from "@life/server/src/memory/index/answered-checks";
import {
  readEpisodeLineById,
  readEpisodeLinesForWindow,
  readEpisodesByIds,
  readEpisodesForUnits,
  readEpisodesOverlapping,
  readObservationById,
  readObservationsAhead,
  readObservationsByIds,
  readObservationsForDays,
  readObservationsForExtract,
  readObservationsForRefs,
  readObservationsForSubjects,
  readObservationsForUnits,
  readObservationsInRange,
  readRecentEpisodesForPeople,
  readVoiceUnitsForPeople,
} from "@life/server/src/memory/index/memory-reads";
import { MEMORY_STORE_SCHEMA } from "@life/server/src/memory/index/memory-store";
import { peopleReadsOf } from "@life/server/src/memory/people/people-reads";
import { readPeople } from "@life/server/src/memory/people/read-people";
import { reindex } from "@life/server/src/memory/search/index-writer";
import { search as searchMemory } from "@life/server/src/memory/search/search";
import {
  CORRECTIONS,
  EPISODES,
} from "@life/server/src/memory/store/memory-paths";
import type { Episode } from "@life/server/src/records/episode";
import {
  appendHistory,
  appendUnits,
  clearIndexHistory,
  unitOf,
} from "@life/server/src/test-data/index-history";
import type { ExplainedQuery } from "@life/server/src/test-data/query-plan-fixture";
import {
  explainedOf,
  planProblemsOf,
  queryProblemsOf,
} from "@life/server/src/test-data/query-plan-fixture";
import { madeBy } from "@life/server/src/test-data/record-fixtures";

/** The queue reads whose plan sorts its whole result in a temp B-tree, or scans a table by no index. A sort inside a
 * correlated subquery (one conversation's turns) is per-row work the ratchet below counts. */

test("architecture-query-plan-ratchet: DML run, aliases and correlated scalar/list subqueries cannot hide", () => {
  const db = new Database(":memory:");
  db.run(
    "create table big (id integer primary key, at text); create table small (id integer)"
  );
  try {
    const queries = explainedOf(() => {
      db.run("delete from big where at = ?", ["x"]);
      db.query(
        "select b.id, (select count(*) from small s where s.id = b.id) from big b"
      ).all();
      db.run("pragma user_version = 1");
    });
    expect(queries).toHaveLength(2);
    expect(
      planProblemsOf(queries[0] as (typeof queries)[number], ["big"])
    ).toEqual(["SCAN big"]);
    expect(
      planProblemsOf(queries[1] as (typeof queries)[number], ["big"])
    ).toContain("CORRELATED SCALAR SUBQUERY 1");
    expect(
      planProblemsOf(
        {
          plan: ["CORRELATED LIST SUBQUERY 2", "SCAN b"],
          sql: "select * from big b",
        },
        ["big"]
      )
    ).toEqual(["CORRELATED LIST SUBQUERY 2", "SCAN b"]);
    expect(
      planProblemsOf(
        {
          plan: ["SEARCH b USING INDEX by_at (at=?)"],
          sql: "select * from big b",
        },
        ["big"]
      )
    ).toEqual([]);
    expect(
      planProblemsOf(
        {
          plan: ["SCAN b USING COVERING INDEX by_chat_at"],
          sql: "select * from big b",
        },
        ["big"]
      )
    ).toEqual([]);
    expect(
      planProblemsOf(
        {
          plan: ["SCAN b USING COVERING INDEX by_chat_at"],
          sql: "select * from big b",
        },
        ["big"],
        { flagIndexScans: true }
      )
    ).toEqual(["SCAN b USING COVERING INDEX by_chat_at"]);
    expect(
      planProblemsOf(
        {
          plan: ["SEARCH b USING INDEX by_at (at>?)"],
          sql: "select * from big b",
        },
        ["big"],
        { flagIndexScans: true }
      )
    ).toEqual([]);
    expect(() =>
      explainedOf(() => {
        throw new Error("fixture");
      })
    ).toThrow("fixture");
    expect(db.query("select 1").get()).toEqual({ "1": 1 });
  } finally {
    db.close();
  }
});

const MEMORY_ENGINE = new Set(["index_dirty", "person_digests", "frozen_only"]);
/** The index's data tables: a plan may never scan one by no index (engine bookkeeping and FTS tables aside). */
const MEMORY_TABLES = [
  ...MEMORY_STORE_SCHEMA.matchAll(/create table (\w+)/g),
].flatMap(([, name = ""]) => (MEMORY_ENGINE.has(name) ? [] : [name]));

/**
 * Plan lines allowed on the index's real reads, each with why: a reason per line, never a count. Only shrinks
 * (`baselines.ts`).
 */
const SCAN_OK: Record<string, string> = {
  "readObservationsForExtract: SCAN obs_subjects_raw USING COVERING INDEX idx_obs_subjects_raw_subj":
    "rawSubjectsFor reads every distinct raw subject to fold it to today's person (#3005: a canon table keyed by person)",
  "readObservationsForSubjects: SCAN obs_subjects_raw USING COVERING INDEX idx_obs_subjects_raw_subj":
    "rawSubjectsFor reads every distinct raw subject to fold it to today's person (#3005: a canon table keyed by person)",
  "readRecentEpisodesForPeople: SCAN episode_people_raw USING INDEX idx_episode_people_raw_person":
    "every distinct raw person folded to today's person, as rawSubjectsFor (#3005)",
  "readVoiceUnitsForPeople: SCAN unit_people_raw USING COVERING INDEX idx_unit_people_raw_person":
    "every distinct raw person folded to today's person, as rawSubjectsFor (#3005)",
  "search.ranged: CORRELATED SCALAR SUBQUERY 1":
    "a hit's unit title, by its primary key, per hit of one page",
  "search.ranged: CORRELATED SCALAR SUBQUERY 2":
    "a hit's unit people, by their primary key, per hit of one page",
  "search.unranged: CORRELATED SCALAR SUBQUERY 1":
    "a hit's unit title, by its primary key, per hit of one page",
  "search.unranged: CORRELATED SCALAR SUBQUERY 2":
    "a hit's unit people, by their primary key, per hit of one page",
  "search.unranged: SCAN episode_days USING COVERING INDEX sqlite_autoindex_episode_days_1":
    "an unranged search ranks every episode's text by its words: the whole set is what it asked",
};

/**
 * The index's problems: a scan of a data table (by an index too: it still reads every row), or a whole result sorted
 * in a temp B-tree by a statement that searches no index (an unbounded set).
 */
const memoryPlanProblemsOf = (queries: ExplainedQuery[]) => [
  ...new Set([
    ...Object.keys(
      queryProblemsOf(queries, MEMORY_TABLES, { flagIndexScans: true })
    ),
    ...queries.flatMap((q) =>
      q.plan.some((line) => line.startsWith("SEARCH"))
        ? []
        : q.plan
            .filter((line) => line === "USE TEMP B-TREE FOR ORDER BY")
            .map((line) => `${q.name}: ${line}`)
    ),
  ]),
];

test("memory-query-plans-real-calls: the index's readers, search, reindex's dirty sets and the answered-corrections page use indexes", async () => {
  clearIndexHistory();
  try {
    appendHistory(30);
    const target = unitOf(1, "2032-03-01", ["person:test-ana"]);
    appendUnits([{ u: target }], 1);
    mkdirSync(EPISODES, { recursive: true });
    writeFileSync(
      join(EPISODES, "2032-03-01.jsonl"),
      `${JSON.stringify(episodeOf(target.id))}\n`
    );
    const correction = (at: string) =>
      appendFileSync(
        CORRECTIONS,
        `${JSON.stringify({
          at,
          kind: "wrong",
          observations: ["obs_000000002710"],
          schemaVersion: 1,
        })}\n`
      );
    // A correction already read: the measured one is appended, never a rewrite (which re-marks every ref, by design).
    correction("2032-03-01T10:00:00.000Z");
    await reindex();
    const people = await readPeople();
    const reads = peopleReadsOf(people);
    const { corrections } = people;
    const ids = ["obs_000000000001"];
    const units = [target.id];
    const range = { from: "2032-02-01", to: "2032-03-31" };
    const named = async (name: string, run: () => unknown) =>
      explainedOf(async () => {
        await run();
      }, name);
    const queries = [
      ...(await named("readEpisodeLineById", () =>
        readEpisodeLineById("ep_000000000001")
      )),
      ...(await named("readEpisodesByIds", () =>
        readEpisodesByIds(["ep_000000000001"], corrections)
      )),
      ...(await named("readEpisodesOverlapping", () =>
        readEpisodesOverlapping(range, corrections)
      )),
      ...(await named("readEpisodeLinesForWindow", () =>
        readEpisodeLinesForWindow(range)
      )),
      ...(await named("readEpisodesForUnits", () =>
        readEpisodesForUnits({ unitIds: units }, corrections)
      )),
      ...(await named("readRecentEpisodesForPeople", () =>
        readRecentEpisodesForPeople(["person:test-ana"], 30, reads)
      )),
      ...(await named("readObservationById", () =>
        readObservationById("obs_000000000001")
      )),
      ...(await named("readObservationsByIds", () =>
        readObservationsByIds(ids, reads)
      )),
      ...(await named("readObservationsForRefs", () =>
        readObservationsForRefs({ ids, sourceRefs: ["w1"], unitIds: units })
      )),
      ...(await named("readObservationsAhead", () =>
        readObservationsAhead(reads, {
          fromDay: "2032-03-01",
          includeIds: ids,
          undatedFromDay: "2032-02-01",
        })
      )),
      ...(await named("readObservationsInRange", () =>
        readObservationsInRange(reads, range)
      )),
      ...(await named("readObservationsForUnits", () =>
        readObservationsForUnits(reads, { extraIds: ids, unitIds: units })
      )),
      ...(await named("readObservationsForDays", () =>
        readObservationsForDays(reads, { dates: ["2032-03-01"] })
      )),
      ...(await named("readObservationsForExtract", () =>
        readObservationsForExtract(reads, {
          priorFromDay: "2031-03-01",
          priorSubjects: ["person:test-ana"],
          recentFromDay: "2032-02-01",
          unitIds: units,
        })
      )),
      ...(await named("readObservationsForSubjects", () =>
        readObservationsForSubjects(reads, {
          minImportance: 2,
          subjects: ["person:test-ana"],
        })
      )),
      ...(await named("readVoiceUnitsForPeople", () =>
        readVoiceUnitsForPeople(["person:test-ana"], reads)
      )),
      ...(await named("readAnsweredCorrectionsPage", () =>
        readAnsweredCorrectionsPage({ limit: 10 })
      )),
      ...(await named("search.unranged", () =>
        searchMemory(
          "errand",
          {},
          () => NO_DELETIONS,
          () => []
        )
      )),
      ...(await named("search.ranged", () =>
        searchMemory(
          "errand",
          range,
          () => NO_DELETIONS,
          () => []
        )
      )),
      ...(await named("reindex.correction", () => {
        correction("2032-03-02T10:00:00.000Z");
        return reindex();
      })),
    ];
    const problems = memoryPlanProblemsOf(queries);
    expect(problems.filter((key) => !(key in SCAN_OK))).toEqual([]);
    // A line fixed leaves the list in the same change.
    expect(
      Object.keys(SCAN_OK).filter((key) => !problems.includes(key))
    ).toEqual([]);
    // Rejecting fixture: a reader whose query dropped its `where` reads every row.
    const db = new Database(":memory:");
    db.run(MEMORY_STORE_SCHEMA);
    try {
      expect(
        memoryPlanProblemsOf(
          explainedOf(() => {
            db.query(
              "select raw_json from observation_lines order by raw_json"
            ).all();
          }, "fixture")
        )
      ).toEqual([
        "fixture: SCAN observation_lines",
        "fixture: USE TEMP B-TREE FOR ORDER BY",
      ]);
    } finally {
      db.close();
    }
  } finally {
    clearIndexHistory();
  }
});

const episodeOf = (unitId: string): Episode => ({
  copies: [],
  day: "2032-03-01",
  end: null,
  id: "ep_000000000001",
  importance: 2,
  madeBy,
  people: [{ ref: "person:test-ana", role: "with" }],
  place: null,
  schemaVersion: 1,
  start: null,
  title: "Errand run",
  units: [unitId],
  what: "An errand with Ana.",
  within: null,
});

test("architecture-query-plan-ratchet: the ledger and decision tables' lookups in index.sqlite use indexes (zero table SCAN)", () => {
  const db = new Database(":memory:");
  db.run(MEMORY_STORE_SCHEMA);
  const tables = [
    "ledger_lines",
    "decision_lines",
    "decision_cards",
    "decision_refs",
    "decision_acts",
  ];
  try {
    const queries = explainedOf(() => {
      db.query(
        "select seq, raw_json from ledger_lines where at >= ? and at <= ?"
      ).all("2026-10-01", "2026-10-02");
      db.query(
        "select seq, raw_json from ledger_lines where target >= ? and target < ?"
      ).all("rem:", "rem;");
      db.query(
        "select seq, id, raw_json from ledger_lines where kind = 'ask' and has_instruction = 1"
      ).all();
      db.query(
        "select raw_json from decision_lines where id = ? order by seq"
      ).all("dec_1");
      db.query(
        "select raw_json from decision_lines where seq > ? order by seq"
      ).all(10);
      db.query(
        "select id from decision_cards where is_settled = 0 order by first_seq"
      ).all();
      db.query(
        "select distinct chat from decision_cards where channel = ?"
      ).all("whatsapp");
      db.query(
        "select id from decision_cards where channel = ? and chat in (select value from json_each(?))"
      ).all("whatsapp", '["c1"]');
      db.query(
        "select card, act, at from decision_acts where at < ? order by at desc, card desc, act desc limit ?"
      ).all("2026-10-02", 10);
      db.query(
        "select card, act, at from decision_acts where (at, card, act) < (?, ?, ?) order by at desc, card desc, act desc limit ?"
      ).all("2026-10-02", "dec_1", "sent", 10);
      db.query("select distinct card from decision_refs where ref = ?").all(
        "obs_1"
      );
    }, "memory-index");
    expect(queries).toHaveLength(11);
    expect(queryProblemsOf(queries, tables)).toEqual({});
  } finally {
    db.close();
  }
});
