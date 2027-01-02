import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

import { explainedOf } from "../test-data/query-plan-fixture";
import { lastActiveWorkerOnMatter } from "./agent-reads";
import { activeProjectOwnerOf } from "./agent-service-read";
import { SCHEMA } from "./agent-service-schema";
import { assignmentSpendOf } from "./agent-service-turn-reads";
import { standingAgents } from "./assignment-reads";
import {
  THREAD_PAGE,
  threadEntriesAskedIn,
  threadEntryWithRepliesOf,
  undeletedThreadEntriesOf,
} from "./thread-reads";

const PRICED_USD = 14.02;
const TOTAL_USD = 16.02;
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
  db.run(`insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at, cost_usd) values
    (1001, 'agent', 'work', 'tick', '2026-12-01', '2026-12-01', 2),
    (1002, 'agent', 'work', 'tick', '2026-12-01', '2026-12-01', null)`);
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

describe("the entry holding an answer", () => {
  it("is found outside the page through the turn's index, never a deleted, open or late row", () => {
    const db = dbOf();
    try {
      db.run(`insert into thread_entry (id, asked_at, turn_id, answered_at, follows, deleted_at, answer) values
        (1,'a',1,'b',null,'c','Gone'), (2,'a',1,'b',null,null,'Yes.'),
        (3,'b',1,'c',null,null,''), (4,'b',1,null,null,null,null),
        (5,'b',1,'c',3,null,'Late.'), (6,'b',2,'c',null,null,''),
        (7,'b',3,'c',null,null,''), (8,'c',3,'c',null,null,'Next.'), (9,'c',3,'c',null,null,'Last.')`);
      const followUp = 3;
      const plans = explainedOf(() => {
        const entries = threadEntriesAskedIn(db, "b", "c");
        expect(entries[0]?.replyEntry).toBe(2);
        expect(entries.slice(1).map((e) => e.replyEntry)).toEqual([
          null,
          null,
          null,
          8,
        ]);
        const focused = threadEntryWithRepliesOf(db, followUp);
        expect(focused[0]?.replyEntry).toBe(2);
        expect(focused[1]?.replyEntry).toBeNull();
      });
      expect(plans).toHaveLength(2);
      for (const { plan } of plans) {
        expect(plan.join(" ")).toContain("thread_entry_by_turn");
        expect(plan.join(" ")).not.toContain("SCAN o");
      }
    } finally {
      db.close();
    }
  });
});

const seedRouting = (db: Database): void => {
  db.run(`insert into agent (id, name, brief, runtime, role, status, folder, created_at) values
    ('agt_000000000001', 'First', 'Test brief', 'claude', null, 'active', '/tmp/a', '2026-12-01T00:00:00Z'),
    ('agt_000000000002', 'Admin', 'Test brief', 'pi', null, 'active', '/tmp/b', '2026-12-01T00:01:00Z'),
    ('agt_000000000003', 'SecondCoder', 'Test brief', 'codex', null, 'active', '/tmp/c', '2026-12-01T00:02:00Z')`);
  db.run(`insert into assignment (id, agent_id, matter_id, opened_at, closed_at, opened_by) values
    ('asg_1', 'agt_000000000002', 'matter_admin', '2026-12-01T01:00:00Z', '2026-12-01T02:00:00Z', 'owner'),
    ('asg_2', 'agt_000000000003', 'matter_code', '2026-12-01T01:00:00Z', '2026-12-01T02:00:00Z', 'owner')`);
};

describe("standingAgents and activeProjectOwnerOf", () => {
  it("reads project ownership, open assignment counts, and lastActiveWorkerOnMatter", () => {
    const db = dbOf();
    try {
      seedRouting(db);
      db.run("update agent set project = 'proj-code' where id = ?", [
        "agt_000000000003",
      ]);
      const standing = standingAgents(db);
      expect(standing.find((a) => a.id === "agt_000000000003")).toMatchObject({
        openAssignments: 0,
        project: "proj-code",
      });
      expect(activeProjectOwnerOf(db, "proj-code")).toBe("agt_000000000003");
      expect(activeProjectOwnerOf(db, "proj-none")).toBeUndefined();
      expect(lastActiveWorkerOnMatter(db, "matter_admin")).toBe(
        "agt_000000000002"
      );
      expect(lastActiveWorkerOnMatter(db, "matter_code")).toBe(
        "agt_000000000003"
      );
    } finally {
      db.close();
    }
  });
});
