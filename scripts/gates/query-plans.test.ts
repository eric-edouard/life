import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  MEMORY_STORE_SCHEMA,
  MEMORY_STORE_VERSION,
} from "@life/server/src/memory/index/memory-store";
import {
  explainedOf,
  planProblemsOf,
  queryProblemsOf,
} from "@life/server/src/test-data/query-plan-fixture";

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

test("architecture-query-plan-ratchet: memory index.sqlite raw-table lookups use indexes (zero table SCAN)", () => {
  const db = new Database(":memory:");
  db.run(MEMORY_STORE_SCHEMA);
  db.run(`pragma user_version = ${MEMORY_STORE_VERSION}`);
  const tables = [
    "episode_lines",
    "episode_units",
    "episode_people_raw",
    "observation_lines",
    "obs_subjects_raw",
    "extracted_lines",
    "supersession_lines",
    "unit_lines",
    "unit_people_raw",
    "unit_quotes",
    "ledger_lines",
    "decision_lines",
    "decision_cards",
    "decision_refs",
    "decision_acts",
  ];
  try {
    const queries = explainedOf(() => {
      db.query(
        "select raw_json from episode_lines where id = ? order by day, line_no"
      ).all("ep_1");
      db.query(
        "select distinct id from episode_lines where start_day <= ? and end_day >= ?"
      ).all("2026-10-20", "2026-10-01");
      db.query("select distinct episode from episode_units where unit = ?").all(
        "unit_1"
      );
      db.query(
        "select episode from episode_people_raw where person = ? and day >= ?"
      ).all("person:a", "2026-10-01");
      db.query("select raw_json from observation_lines where id = ?").get(
        "obs_1"
      );
      db.query(
        "select seq, raw_json from observation_lines where date >= ? and date <= ? order by seq"
      ).all("2026-10-01", "2026-10-31");
      db.query(
        "select seq, raw_json from observation_lines where when_day >= ?"
      ).all("2026-10-01");
      db.query(
        "select seq, raw_json from observation_lines where source_ref = ?"
      ).all("msg:whatsapp|m1");
      db.query(
        "select seq, raw_json from observation_lines where importance >= ?"
      ).all(2);
      db.query("select obs_id from obs_subjects_raw where subject = ?").all(
        "person:a"
      );
      db.query(
        "select raw_json from extracted_lines where unit = ? order by seq"
      ).all("unit_1");
      db.query(
        "select seq, by_id, raw_json from supersession_lines where obs_id = ?"
      ).all("obs_1");
      db.query("select id from unit_lines where is_drop = 0 and id = ?").all(
        "unit_1"
      );
      db.query("select unit from unit_people_raw where person = ?").all(
        "person:a"
      );
      db.query("select distinct date from unit_quotes where ref = ?").all(
        "msg:whatsapp|m1"
      );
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
    expect(queries.length).toBeGreaterThanOrEqual(20);
    expect(queryProblemsOf(queries, tables)).toEqual({});
  } finally {
    db.close();
  }
});
