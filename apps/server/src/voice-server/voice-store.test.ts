import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { voiceDbOf } from "../test-data/voice-store-test-db";
import { openStore, requireCaughtUp, VOICE_STORE_VERSION } from "./voice-store";

test("voice-derived-store-version: a store at the current version reopens as it was: rows, marks and cursor kept", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-voice-store-"));
  const first = openStore(dir);
  voiceDbOf(first).run(
    "insert into turns (job_id, turn_index, conversation_id, start_at, seen_at) values ('j', 0, 'c', 't', 's')"
  );
  voiceDbOf(first).run("insert into marks values ('j', 0, '[]')");
  voiceDbOf(first).run("update feed_state set refolding = 0 where id = 1");
  writeFileSync(first.cursor, "42");
  first.close();

  const again = openStore(dir);
  expect(voiceDbOf(again).query("select seen_at from turns").all()).toEqual([
    { seen_at: "s" },
  ]);
  expect(
    voiceDbOf(again).query("select count(*) as n from marks").get()
  ).toEqual({
    n: 1,
  });
  expect(
    voiceDbOf(again)
      .query("select refolding from feed_state where id = 1")
      .get()
  ).toEqual({ refolding: 0 });
  expect(existsSync(again.cursor)).toBe(true);
  again.close();
});

for (const version of Array.from(
  { length: VOICE_STORE_VERSION },
  (_, i) => i
)) {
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
        expect(voiceDbOf(current).query("select * from marks").get()).toEqual({
          job_id: "fixture-job",
          refs: "[]",
          turn_index: 0,
        });
        expect(
          voiceDbOf(current).query("select * from refold_turn_seen").get()
        ).toEqual({
          job_id: "fixture-job",
          seen_at: "fixture-seen",
          turn_index: 0,
        });
        expect(voiceDbOf(current).query("pragma user_version").get()).toEqual({
          user_version: VOICE_STORE_VERSION,
        });
        expect(existsSync(current.cursor)).toBe(false);
        expect(() => requireCaughtUp(current)).toThrow(
          "rebuilding its recordings"
        );
      } finally {
        current.close();
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });
}
