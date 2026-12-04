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
import { pollEvents } from "./event-poll";

// `ask.received`: his asks still waiting, past the cursor, for the answerer alone, each with his words and the talk
// just before; none from before its first poll. A made-up thread.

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
        cards: [],
        entry: asked,
        screen: null,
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

// Regression (4 Dec 2026): he answered a card, then asked "send it on WhatsApp too"; the answerer saw only the talk,
// not the card, so it could not know what "it" was.
test("each ask carries the cards around it: what was asked, his answer and the drafts; none withdrawn", async () => {
  const first = await poll(null);
  const asked = new Date(Date.now() - 60_000);
  const id = "dec_0000000000c1";
  // Regression (PR review, 4 Dec): a withdrawn card read "not answered yet" though gone from his thread.
  const gone = "dec_0000000000c2";
  appendJsonl(
    DECISIONS,
    Line,
    [id, gone].map((cardId) => ({
      asker: "planner",
      at: asked.toISOString(),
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
    recordDelivered(c, { rules: ["good moment"], verdict: "deliver" }, asked);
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
  const [e] = (await poll(first.cursor)).events;
  expect(e?.data).toHaveProperty("screen", { open: id, tab: "thread" });
  expect(e?.data).toHaveProperty("cards", [
    {
      answer: { at: expect.any(String), note: null, options: ["Skip"] },
      at: asked.toISOString(),
      drafts: [
        { channel: "line", text: "Quick update: all green.", to: "Team" },
      ],
      ref: id,
      sent: false,
      title: "Send the status update in LINE",
    },
  ]);
});
