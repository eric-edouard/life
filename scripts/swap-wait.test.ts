import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { waitingAsksOf } from "@life/server/src/desk-store/thread-reads";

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
    "create table thread_entry (id integer primary key, asked_at text not null, words text, answer text, error text, turn_id integer, deleted_at text, ask_key text, screen text, follows integer)"
  );
  db.run(
    "create table thread_entry_file (entry_id integer, position integer, file_id text, name text, type text)"
  );
  const waits = () => Object.values(db.query(WAIT).get() ?? {})[0];
  const ask = (
    at: string,
    answer: string | null,
    error: string | null,
    turn: number | null = null
  ) =>
    db.run(
      "insert into thread_entry (asked_at, words, answer, error, turn_id) values (?, 'Send it on WhatsApp too', ?, ?, ?)",
      [at, answer, error, turn]
    );
  // The swap counts exactly the asks the desk resumes (`waitingAsksOf`) within its 6 minutes.
  const desk = () => waitingAsksOf(db, ago(6 * 60_000)).length;
  expect(waits()).toBe(0);
  ask(ago(10 * 60_000), null, null);
  ask(ago(5000), "Done.", null);
  ask(ago(5000), null, "No answer came: say it again.");
  ask(ago(5000), null, null, 1);
  expect(waits()).toBe(0);
  expect(desk()).toBe(0);
  ask(ago(20_000), null, null);
  expect(waits()).toBe(1);
  expect(desk()).toBe(1);
  // An ask of files alone waits too; an agent's late reply (it follows an ask, no words) is never his ask.
  const files = Number(
    db.run("insert into thread_entry (asked_at, words) values (?, '')", [
      ago(10_000),
    ]).lastInsertRowid
  );
  db.run(
    "insert into thread_entry_file (entry_id, position, file_id, name, type) values (?, 0, 'file_a', 'beach.jpg', 'image/jpeg')",
    [files]
  );
  db.run(
    "insert into thread_entry (asked_at, words, follows) values (?, '', 1)",
    [ago(10_000)]
  );
  expect(waits()).toBe(2);
  expect(desk()).toBe(2);
  db.close();
});

test("a store from before ask files still reads", () => {
  const db = new Database(":memory:");
  db.run("create table agent (id text primary key, status text)");
  db.run(
    "create table turn (agent_id text, started_at text, begun_at text, ended_at text)"
  );
  db.run(
    "create table thread_entry (id integer primary key, asked_at text not null, words text, answer text, error text, turn_id integer, deleted_at text, ask_key text, screen text, follows integer)"
  );
  expect(Object.values(db.query(WAIT).get() ?? {})[0]).toBe(0);
  db.close();
});
