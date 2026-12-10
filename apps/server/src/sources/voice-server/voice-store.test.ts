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
