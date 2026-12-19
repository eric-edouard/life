import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import { deletionsOf } from "../memory/corrections/deletions";
import type { Correction } from "../records/correction";
import { SCHEMA } from "./agent-service-schema";
import { isSessionClearOfDeletions } from "./deleted-content-sessions";

// Which sessions may hold words he deleted, read from his deletion records and the store alone. Made-up rows.

const at = (minute: number) =>
  new Date(Date.UTC(2026, 10, 18, 9, minute)).toISOString();

const deletion = (
  minute: number,
  refs: string[],
  shown: string[] = []
): Correction => ({
  at: at(minute),
  cuts: [],
  kind: "deleted",
  oldHashes: [],
  refs,
  said: "a".repeat(16),
  schemaVersion: 1,
  shown,
  withSources: false,
});

/** A store with sessions `a` (turns 0–5), `b` (open since 20, begun) and `c` (opened at 40). */
const store = () => {
  const db = new Database(":memory:");
  db.exec(SCHEMA);
  for (const [agent, ref, started] of [
    ["agt_a", "s_a", 0],
    ["agt_b", "s_b", 20],
    ["agt_c", "s_c", 40],
  ] as const) {
    db.run(
      "insert into session (agent_id, runtime, ref, link, started_at) values (?, 'codex', ?, 'x', ?)",
      [agent, ref, at(started)]
    );
  }
  db.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at, begun_at, ended_at) values ('agt_a', 'asg', 's_a', 'c', ?, ?, ?)",
    [at(0), at(0), at(5)]
  );
  db.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at, begun_at) values ('agt_b', 'asg', 's_b', 'c', ?, ?)",
    [at(20), at(20)]
  );
  db.run(
    "insert into thread_entry (id, asked_at, words) values (7, ?, 'made up')",
    [at(10)]
  );
  return db;
};

test("no deletion: every session goes on", () => {
  const db = store();
  const d = deletionsOf([]);
  expect(isSessionClearOfDeletions(db, "agt_a", "s_a", d)).toBe(true);
});

test("a memory ref: every session opened before the deletion holds it, a later one does not", () => {
  const db = store();
  const d = deletionsOf([deletion(30, ["obs_made_up"])]);
  expect(isSessionClearOfDeletions(db, "agt_a", "s_a", d)).toBe(false);
  expect(isSessionClearOfDeletions(db, "agt_b", "s_b", d)).toBe(false);
  expect(isSessionClearOfDeletions(db, "agt_c", "s_c", d)).toBe(true);
});

test("a deleted read (`shown`) counts as a deletion of unknown origin", () => {
  const db = store();
  const d = deletionsOf([deletion(30, [], ["derived:made-up"])]);
  expect(isSessionClearOfDeletions(db, "agt_a", "s_a", d)).toBe(false);
});

test("a thread entry: a session whose turns all ended before it was asked does not hold it", () => {
  const db = store();
  const d = deletionsOf([deletion(30, ["thread:7"])]);
  expect(isSessionClearOfDeletions(db, "agt_a", "s_a", d)).toBe(true);
  expect(isSessionClearOfDeletions(db, "agt_b", "s_b", d)).toBe(false);
});

test("a session the store has no row for is not trusted once he deleted anything", () => {
  const db = store();
  const d = deletionsOf([deletion(30, ["obs_made_up"])]);
  expect(isSessionClearOfDeletions(db, "agt_a", "s_unknown", d)).toBe(false);
});
