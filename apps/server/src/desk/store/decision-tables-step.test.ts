import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_FOLDERS } from "../../core/platform";
import { SCHEMA } from "../../desk-store/desk-schema";
import { NOT_MIGRATED } from "../../desk-store/desk-shape";
import { openDesk } from "./desk-writes";
import { stepDecisionTables } from "./store-step";

// The decision tables' store step (6 Dec 2026), deleted with it once run on his store.

const T = "2026-11-18T09:00:00.000Z";

test("a store whose decisions are still cards is refused by openDesk; the step copies both tables' rows into their decision names behind its own copy, once, beside a new empty table openDesk already made", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(SCHEMA);
  db.run(
    "create table card (decision_id text primary key, assignment_id text not null)"
  );
  db.run(
    "create table spending_stop_card (decision_id text primary key, assignment_id text not null, turn_id integer not null, approve_option text not null, asked_at text not null)"
  );
  db.run(
    "create index spending_stop_card_by_assignment on spending_stop_card (assignment_id, turn_id)"
  );
  db.run("insert into card values ('dec_a', 'asg_1'), ('dec_b', 'asg_2')");
  db.run(
    "insert into spending_stop_card values ('dec_b', 'asg_2', 4, 'keep', ?)",
    [T]
  );
  db.close();
  expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  expect(stepDecisionTables(path, APP_FOLDERS.state)).toBe("skipped");
  expect(stepDecisionTables(path, dir)).toBe("migrated");
  expect(stepDecisionTables(path, dir)).toBe("in shape");
  expect(
    readdirSync(dir).filter((f) => f.startsWith("desk-before-decision-tables-"))
  ).toHaveLength(1);
  const after = openDesk(path);
  expect(
    after.query("select * from decision_owner order by decision_id").all()
  ).toEqual([
    { assignment_id: "asg_1", decision_id: "dec_a" },
    { assignment_id: "asg_2", decision_id: "dec_b" },
  ]);
  expect(after.query("select * from spending_stop_decision").all()).toEqual([
    {
      approve_option: "keep",
      asked_at: T,
      assignment_id: "asg_2",
      decision_id: "dec_b",
      turn_id: 4,
    },
  ]);
  expect(
    after.query("select name from sqlite_master where name like '%card%'").all()
  ).toEqual([]);
  after.close();
});

test("a store from before spending stops (only `card`) still takes the step: its owners copied, no spending stop made up", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(SCHEMA);
  db.run("drop table spending_stop_decision");
  db.run(
    "create table card (decision_id text primary key, assignment_id text not null)"
  );
  db.run("insert into card values ('dec_a', 'asg_1')");
  db.close();
  expect(stepDecisionTables(path, dir)).toBe("migrated");
  const after = openDesk(path);
  expect(after.query("select * from decision_owner").all()).toEqual([
    { assignment_id: "asg_1", decision_id: "dec_a" },
  ]);
  expect(after.query("select * from spending_stop_decision").all()).toEqual([]);
  after.close();
});
