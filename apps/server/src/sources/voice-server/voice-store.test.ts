import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "./voice-store";

test("voice-derived-store-version: a store at the current version reopens as it was: rows, marks and cursor kept", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-voice-store-"));
  const first = openStore(dir);
  first.db.run(
    "insert into turns (job_id, turn_index, conversation_id, start_at, seen_at) values ('j', 0, 'c', 't', 's')"
  );
  first.db.run("insert into marks values ('j', 0, '[]')");
  first.db.run("update feed_state set refolding = 0 where id = 1");
  writeFileSync(first.cursor, "42");
  first.db.close();

  const again = openStore(dir);
  expect(again.db.query("select seen_at from turns").all()).toEqual([
    { seen_at: "s" },
  ]);
  expect(again.db.query("select count(*) as n from marks").get()).toEqual({
    n: 1,
  });
  expect(
    again.db.query("select refolding from feed_state where id = 1").get()
  ).toEqual({ refolding: 0 });
  expect(existsSync(again.cursor)).toBe(true);
  again.db.close();
});

for (const version of [0, 1, 2]) {
  test(`voice-derived-store-version: version ${version} keeps marks and stages seen_at before refolding`, () => {
    const dir = mkdtempSync(join(tmpdir(), "life-voice-old-"));
    const file = join(dir, "voice.sqlite");
    const old = new Database(file);
    old.run(`create table turns (job_id text, turn_index integer, seen_at text); insert into turns values ('fixture-job',0,'fixture-seen');
      create table marks (job_id text, turn_index integer, refs text, primary key(job_id,turn_index)); insert into marks values ('fixture-job',0,'[]');
      pragma user_version=${version};`);
    old.close();
    writeFileSync(join(dir, "cursor.json"), "42");
    try {
      const current = openStore(dir);
      try {
        expect(current.db.query("select * from marks").get()).toEqual({
          job_id: "fixture-job",
          refs: "[]",
          turn_index: 0,
        });
        expect(
          current.db.query("select * from refold_turn_seen").get()
        ).toEqual({
          job_id: "fixture-job",
          seen_at: "fixture-seen",
          turn_index: 0,
        });
        expect(current.db.query("pragma user_version").get()).toEqual({
          user_version: 3,
        });
        expect(existsSync(current.cursor)).toBe(false);
        expect(() => requireCaughtUp(current)).toThrow("refolding");
      } finally {
        current.db.close();
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
}

import { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { requireCaughtUp } from "./voice-store";
