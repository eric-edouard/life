import { Database } from "bun:sqlite";
import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { appendJsonl } from "../core/files";
import { DESK_STORE } from "../core/paths";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as platform from "../core/platform";
import { setSettings } from "../core/settings";
import { recordDelivered } from "../memory/decision-delivery";
import { DECISIONS, DECISIONS_VERSION, Line } from "../memory/decision-lines";
import { answerDecision, withdrawDeletedCards } from "../memory/decisions";
import { askFilePathOf } from "./ask-files";
import { pollEvents } from "./event-poll";

// `ask.received`: every ask of his still waiting (asked within 30 min), on every poll, for the answerer alone, each with
// his words, the talk and cards just before, and his screen. A made-up thread.

const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
let db: Database;
beforeEach(() => {
  setSettings({ desk: { asksAnsweredBy: "t3-test", runtimes: {} } });
  rmSync(DECISIONS, { force: true });
  rmSync(dirname(DESK_STORE), { force: true, recursive: true });
  mkdirSync(dirname(DESK_STORE), { recursive: true });
  db = new Database(DESK_STORE, { create: true, strict: true });
  db.run(
    "create table thread_entry (id integer primary key, ask_key text unique, asked_at text not null, words text, screen text, turn_id integer, answer text, error text, refs text not null default '[]', reactions text not null default '[]', answered_at text, deleted_at text, follows integer)"
  );
  db.run(
    "create table thread_entry_file (entry_id integer, position integer, file_id text, name text, type text)"
  );
});
afterAll(() => {
  own.mockRestore();
  setSettings({ desk: null });
});

let asked = 0;
/** One entry of his, asked a second after the one before, starting a minute ago. */
const entry = (words: string, more = "null, null, null, null") => {
  asked += 1;
  return Number(
    db.run(
      `insert into thread_entry (asked_at, words, answer, error, deleted_at, turn_id) values (?, ?, ${more})`,
      [new Date(Date.now() - 60_000 + 1000 * asked).toISOString(), words]
    ).lastInsertRowid
  );
};
const poll = (agent = "t3-test") =>
  pollEvents({ arguments: {}, cursor: null, name: "ask.received" }, agent, {
    id: agent,
    kind: "agent",
  });

// Regression (4 Dec 2026): a restart cut his ask after the answerer's cursor had passed it; asked again under its key,
// nothing picked it up and it ended "T3 didn't answer". Every ask still waiting is given on every poll.
test("every ask still waiting, on every poll, with his words and the talk before; answered, failed, deleted, a native turn's and old ones never", async () => {
  entry("Hi", "'Hello.', null, null, null");
  const waiting = entry("What's on today?");
  entry("Failed", "null, 'no', null, null");
  entry("Gone", "null, null, '2026-12-04T10:01:00.000Z', null");
  entry("A native turn's", "null, null, null, 3");
  db.run("insert into thread_entry (asked_at, words) values (?, ?)", [
    new Date(Date.now() - 31 * 60_000).toISOString(),
    "Long ago",
  ]);
  const first = await poll();
  expect(first.nextPollMs).toBe(1000);
  expect(first.events).toEqual([
    {
      data: {
        around: [
          expect.objectContaining({ words: "Long ago" }),
          expect.objectContaining({ answer: "Hello.", words: "Hi" }),
        ],
        at: expect.any(String),
        cards: [],
        entry: waiting,
        files: [],
        screen: null,
        words: "What's on today?",
      },
      eventId: `ask:${waiting}`,
      name: "ask.received",
      timestamp: expect.any(String),
    },
  ]);
  expect((await poll()).events).toEqual(first.events);
});

test("an ask of files alone reaches the answerer, each file at its path in his order", async () => {
  const id = entry("");
  const a = `file_${"a".repeat(64)}`;
  const b = `file_${"b".repeat(64)}`;
  db.run(
    "insert into thread_entry_file (entry_id, position, file_id, name, type) values (?1, 1, ?2, 'lease.pdf', 'application/pdf'), (?1, 0, ?3, 'beach.jpg', 'image/jpeg')",
    [id, b, a]
  );
  const [ask] = (await poll()).events as {
    data: { files: unknown[]; words: string };
  }[];
  expect(ask?.data.words).toBe("");
  expect(ask?.data.files).toEqual([
    {
      id: a,
      name: "beach.jpg",
      path: askFilePathOf(a),
      type: "image/jpeg",
    },
    {
      id: b,
      name: "lease.pdf",
      path: askFilePathOf(b),
      type: "application/pdf",
    },
  ]);
});

test("an ask his deletion names goes to no answerer, its files included, before the desk blanks it", async () => {
  const id = entry("");
  db.run(
    "insert into thread_entry_file (entry_id, position, file_id, name, type) values (?, 0, ?, 'lease.pdf', 'application/pdf')",
    [id, `file_${"a".repeat(64)}`]
  );
  const gone = spyOn(
    await import("../memory/memory-files"),
    "deletionsNow"
  ).mockReturnValue({ refs: new Set([`thread:${id}`]) } as never);
  expect((await poll()).events).toEqual([]);
  gone.mockRestore();
});

test("only the answerer the setting names polls his asks", async () => {
  await expect(poll("someone-else")).rejects.toThrow("desk.asksAnsweredBy");
  setSettings({ desk: { runtimes: {} } });
  await expect(poll()).rejects.toThrow("desk.asksAnsweredBy");
});

// Regression (4 Dec 2026): he answered a card, then asked "send it on WhatsApp too"; the answerer saw only the talk,
// not the card, so it could not know what "it" was.
test("each ask carries the cards around it: what was asked, his answer and its draft; none withdrawn", async () => {
  const cardAt = new Date(Date.now() - 60_000);
  const id = "dec_0000000000c1";
  // Regression (PR review, 4 Dec): a withdrawn card read "not answered yet" though gone from his thread.
  const gone = "dec_0000000000c2";
  appendJsonl(
    DECISIONS,
    Line,
    [id, gone].map((cardId) => ({
      asker: "planner",
      at: cardAt.toISOString(),
      context: "",
      deadline: new Date(Date.now() + 86_400_000).toISOString(),
      draft: {
        channel: "line",
        chat: "c1",
        text: "Quick update: all green.",
        to: "Team",
      },
      id: cardId,
      kind: "asked",
      links: [],
      onSilence: null,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "skip", label: "Skip" },
      ],
      question: "Send this update?",
      schemaVersion: DECISIONS_VERSION,
      title: "Send the status update in LINE",
    }))
  );
  for (const c of [id, gone]) {
    recordDelivered(c, { rules: ["good moment"], verdict: "deliver" }, cardAt);
  }
  await answerDecision(id, ["skip"], undefined, { via: "connector" });
  withdrawDeletedCards([gone]);
  db.run(
    "insert into thread_entry (asked_at, words, screen) values (?, ?, ?)",
    [
      new Date().toISOString(),
      "Could you also send it on WhatsApp?",
      JSON.stringify({ open: id, tab: "thread" }),
    ]
  );
  const [e] = (await poll()).events;
  expect(e?.data).toHaveProperty("screen", { open: id, tab: "thread" });
  expect(e?.data).toHaveProperty("cards", [
    {
      answer: { at: expect.any(String), note: null, options: ["Skip"] },
      at: cardAt.toISOString(),
      draft: {
        channel: "line",
        text: "Quick update: all green.",
        to: "Team",
      },
      ref: id,
      sent: false,
      title: "Send the status update in LINE",
    },
  ]);
});

// Gap of 5 Dec 2026: with the Personal agent stopped, a confirmed arrival went to no one. The answerer polls the ones
// handed to it (`answerer_event`), from its cursor.
// Regression (5 Dec 2026, answerer-first-poll): a first poll started at the newest row, so an arrival handed before the
// watcher's first poll (or after it lost its cursor) was never delivered, its matter already marked offered.
test("arrival.confirmed: the answerer alone, from its cursor; a first poll reads what was handed within the look-back", async () => {
  const arrivalPoll = (cursor: string | null, agent = "t3-test") =>
    pollEvents({ arguments: {}, cursor, name: "arrival.confirmed" }, agent, {
      id: agent,
      kind: "agent",
    });
  db.run(
    "create table answerer_event (event_id text primary key, name text not null, payload text not null, handed_at text not null)"
  );
  expect((await arrivalPoll(null)).events).toEqual([]);
  const hand = (id: string, ago = 0) =>
    db.run("insert into answerer_event values (?, 'arrival.confirmed', ?, ?)", [
      id,
      JSON.stringify({ id, source: "whatsapp" }),
      new Date(Date.now() - ago).toISOString(),
    ]);
  hand("whatsapp:0", 13 * 3_600_000);
  // A first poll that reads none still never hands the older ones after.
  const empty = await arrivalPoll(null);
  expect(empty.events).toEqual([]);
  expect((await arrivalPoll(empty.cursor)).events).toEqual([]);
  hand("whatsapp:1");
  const first = await arrivalPoll(null);
  expect(first.events.map((e) => e.eventId)).toEqual(["arrival:whatsapp:1"]);
  hand("whatsapp:2");
  const next = await arrivalPoll(first.cursor);
  expect(next.events.map((e) => e.eventId)).toEqual(["arrival:whatsapp:2"]);
  expect((await arrivalPoll(next.cursor)).events).toEqual([]);
  await expect(arrivalPoll(null, "another")).rejects.toThrow("asksAnsweredBy");
});
