import { Database } from "bun:sqlite";
import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DESK_STORE } from "../core/paths";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as platform from "../core/platform";
import { setSettings } from "../core/settings";
import { pollEvents } from "./event-poll";

// `ask.received`: his asks still waiting, past the cursor, for the answerer alone, each with his words and the talk
// just before; none from before its first poll. A made-up thread.

const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
let db: Database;
beforeEach(() => {
  setSettings({ desk: { asksAnsweredBy: "t3-test", runtimes: {} } });
  rmSync(dirname(DESK_STORE), { force: true, recursive: true });
  mkdirSync(dirname(DESK_STORE), { recursive: true });
  db = new Database(DESK_STORE, { create: true, strict: true });
  db.run(
    "create table thread_entry (id integer primary key, ask_key text unique, asked_at text not null, words text, screen text, turn_id integer, answer text, error text, refs text not null default '[]', reactions text not null default '[]', answered_at text, deleted_at text, follows integer)"
  );
});
afterAll(() => {
  own.mockRestore();
  setSettings({ desk: null });
});

const entry = (words: string, more = "") =>
  Number(
    db.run(
      `insert into thread_entry (asked_at, words, answer, error, deleted_at) values ('2026-12-04T10:00:0${Number(db.query<{ n: number }, []>("select count(*) as n from thread_entry").get()?.n ?? 0)}.000Z', ?, ${more || "null, null, null"})`,
      [words]
    ).lastInsertRowid
  );
const poll = (cursor: string | null, agent = "t3-test") =>
  pollEvents({ arguments: {}, cursor, name: "ask.received" }, agent);

test("from its first poll on, each waiting ask once, with his words and the talk before; answered, failed and deleted ones never", async () => {
  entry("Before the first poll?");
  const first = await poll(null);
  expect(first.events).toEqual([]);
  entry("Hi", "'Hello.', null, null");
  const asked = entry("What's on today?");
  entry("Failed", "null, 'no', null");
  entry("Gone", "null, null, '2026-12-04T10:01:00.000Z'");
  const next = await poll(first.cursor);
  expect(next.nextPollMs).toBe(1000);
  expect(next.events).toEqual([
    {
      data: {
        around: [
          expect.objectContaining({ words: "Before the first poll?" }),
          expect.objectContaining({ answer: "Hello.", words: "Hi" }),
        ],
        at: expect.any(String),
        entry: asked,
        words: "What's on today?",
      },
      eventId: `ask:${asked}`,
      name: "ask.received",
      timestamp: expect.any(String),
    },
  ]);
  expect((await poll(next.cursor)).events).toEqual([]);
});

test("only the answerer the setting names polls his asks", async () => {
  await expect(poll(null, "someone-else")).rejects.toThrow(
    "desk.asksAnsweredBy"
  );
  setSettings({ desk: { runtimes: {} } });
  await expect(poll(null)).rejects.toThrow("desk.asksAnsweredBy");
});
