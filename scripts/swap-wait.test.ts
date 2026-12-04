import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// What a Life.app swap waits on (`tools/swap-wait.sql`), on a made-up store. Regression (4 Dec 2026): a swap restarted
// Life 20 s into his ask, answered from outside (no desk turn), so the answer was lost.

const WAIT = readFileSync(join(LIFE_CODE_DIR, "tools/swap-wait.sql"), "utf8");
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

test("a swap waits on his ask still waiting on an answer, never on one answered, failed or long gone", () => {
  // Only the columns the query reads, as the desk's store has them.
  const db = new Database(":memory:");
  db.run("create table agent (id text primary key, status text)");
  db.run(
    "create table turn (agent_id text, started_at text, begun_at text, ended_at text)"
  );
  db.run(
    "create table thread_entry (id integer primary key, asked_at text not null, words text, answer text, error text, deleted_at text)"
  );
  const waits = () => Object.values(db.query(WAIT).get() ?? {})[0];
  const ask = (at: string, answer: string | null, error: string | null) =>
    db.run(
      "insert into thread_entry (asked_at, words, answer, error) values (?, 'Send it on WhatsApp too', ?, ?)",
      [at, answer, error]
    );
  expect(waits()).toBe(0);
  ask(ago(10 * 60_000), null, null);
  ask(ago(5000), "Done.", null);
  ask(ago(5000), null, "T3 didn't answer: say it again.");
  expect(waits()).toBe(0);
  ask(ago(20_000), null, null);
  expect(waits()).toBe(1);
  db.close();
});
