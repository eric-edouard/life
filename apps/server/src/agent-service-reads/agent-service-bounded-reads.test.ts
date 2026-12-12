import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { explainedOf } from "../test-data/query-plan-fixture";
import { SCHEMA } from "./agent-service-schema";
import { assignmentSpendOf } from "./agent-service-turn-reads";
import {
  THREAD_PAGE,
  threadEntriesAskedIn,
  undeletedThreadEntriesOf,
} from "./thread-reads";

const PRICED_USD = 14.02;
const TOTAL_USD = 16.27;
const LAST_PRICED_TURN = 1000;
const SMALL_PAGE = 3;
const dbOf = (): Database => {
  const db = new Database(":memory:");
  db.run(SCHEMA);
  return db;
};
const seedSpend = (db: Database): void => {
  db.run(`with recursive ids(id) as (select 1 union all select id + 1 from ids where id < 1000)
    insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at, model, tokens_in, tokens_out, tokens_cached)
    select id, 'agent', 'work', 'tick', '2026-12-01T00:00:00Z', '2026-12-01T00:01:00Z', 'claude:opus', 1000, 500, 100 from ids`);
  db.run(`insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at, cost_usd, search_usd) values
    (1001, 'agent', 'work', 'tick', '2026-12-01', '2026-12-01', 2, 0.25),
    (1002, 'agent', 'work', 'tick', '2026-12-01', '2026-12-01', null, null)`);
};

describe("desk-spend-thread-reads-bounded", () => {
  it("sums priced, billed and null usage inside SQLite, including an empty assignment", () => {
    const db = dbOf();
    try {
      expect(assignmentSpendOf(db, "none")).toStrictEqual({
        stoppedAtUsd: 0,
        usd: 0,
      });
      seedSpend(db);
      const plans = explainedOf(() => {
        assignmentSpendOf(db, "work", LAST_PRICED_TURN);
      });
      expect(plans.flatMap((q) => q.plan)).toContain(
        "USE TEMP B-TREE FOR GROUP BY"
      );
      expect(assignmentSpendOf(db, "work", LAST_PRICED_TURN)).toStrictEqual({
        stoppedAtUsd: PRICED_USD,
        usd: TOTAL_USD,
      });
      db.run(`insert into turn (agent_id, assignment_id, cause, started_at, ended_at, model, cost_usd, tokens_in)
        values ('agent', 'work', 'tick', '2026-12-01', '2026-12-01', 'claude:opus', 0, 1000)`);
      expect(assignmentSpendOf(db, "work", LAST_PRICED_TURN)).toStrictEqual({
        stoppedAtUsd: PRICED_USD,
        usd: TOTAL_USD,
      });
    } finally {
      db.close();
    }
  });
  it("caps the default thread page and continues backward while keeping deletion preview complete", () => {
    const db = dbOf();
    try {
      db.run(
        `with recursive ids(id) as (select 1 union all select id + 1 from ids where id < ?)
        insert into thread_entry (id, asked_at, words) select id, '2026-12-01T00:00:00Z', 'hello' from ids`,
        [THREAD_PAGE * 2 + 1]
      );
      expect(threadEntriesAskedIn(db, "2026-12-01", "2026-12-02")).toHaveLength(
        THREAD_PAGE
      );
      expect(
        threadEntriesAskedIn(db, "2026-12-01", "2026-12-02", {
          beforeId: THREAD_PAGE + SMALL_PAGE + 1,
          limit: SMALL_PAGE,
        }).map((e) => e.id)
      ).toStrictEqual([
        THREAD_PAGE + 1,
        THREAD_PAGE + 2,
        THREAD_PAGE + SMALL_PAGE,
      ]);
      expect(
        threadEntriesAskedIn(db, "2026-12-01", "2026-12-02", {
          beforeId: SMALL_PAGE,
        }).map((e) => e.id)
      ).toStrictEqual([1, 2]);
      expect(undeletedThreadEntriesOf(db)).toHaveLength(THREAD_PAGE * 2 + 1);
    } finally {
      db.close();
    }
  });
});
