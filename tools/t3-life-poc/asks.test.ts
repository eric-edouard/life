import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  answerAsk,
  answerTextOf,
  askMessageOf,
  type Run,
  readRun,
} from "./asks";

// His asks relayed to the main thread: picked up before the turn, its text sent as it grows, then whole when it ends;
// one nobody waits on, skipped; a turn with no text posts none. Made-up words.

const asked = {
  around: [{ answer: "Hello.", at: "2026-12-04T10:00:00.000Z", words: "Hi" }],
  at: "2026-12-04T10:00:05.000Z",
  entry: 7,
  words: "What's on today?",
};

/** One ask over the turn's reads in order (the last one repeats); `refuseFrom`: the call from which Life refuses. */
const run = async (reads: Run[], refuseFrom = Number.POSITIVE_INFINITY) => {
  const calls: unknown[] = [];
  const turns: string[] = [];
  let i = 0;
  await answerAsk(asked, "thread-1", {
    call: (name, args) => {
      calls.push([name, args]);
      return calls.length > refuseFrom
        ? Promise.reject(new Error("Not done"))
        : Promise.resolve({ done: true });
    },
    everyMs: 0,
    log: () => undefined,
    read: () => {
      const r = reads[Math.min(i, reads.length - 1)] as Run;
      i += 1;
      return r;
    },
    send: (_thread, message) => {
      turns.push(message);
      return Promise.resolve("run-1");
    },
  });
  return { calls, turns };
};

test("picked up, one turn with his words and the talk before, its text as it grows, then whole", async () => {
  const { calls, turns } = await run([
    { status: "running", text: undefined },
    { status: "running", text: "🫡 Lunch" },
    { status: "running", text: "🫡 Lunch" },
    { status: "running", text: "🫡 Lunch at 1." },
    { status: "completed", text: "🫡 Lunch at 1. Then gym." },
  ]);
  expect(calls).toEqual([
    ["answer_ask", { entry: 7 }],
    ["answer_ask", { entry: 7, partial: true, text: "Lunch" }],
    ["answer_ask", { entry: 7, partial: true, text: "Lunch at 1." }],
    ["answer_ask", { entry: 7, text: "Lunch at 1. Then gym." }],
  ]);
  expect(turns[0]).toContain(
    'His words (2026-12-04T10:00:05.000Z): "What\'s on today?"'
  );
  expect(turns[0]).toContain('Life answered: "Hello."');
});

test("an ask nobody waits on runs no turn; a turn with no text, or failed, posts none; a refusal stops it", async () => {
  expect((await run([], 0)).turns).toEqual([]);
  expect((await run([{ status: "completed", text: "🫡 " }])).calls).toEqual([
    ["answer_ask", { entry: 7 }],
  ]);
  expect(
    (
      await run(
        [
          { status: "running", text: "A" },
          { status: "running", text: "AB" },
        ],
        2
      )
    ).calls
  ).toHaveLength(3);
  // A failed turn's text so far is no answer.
  expect(
    (
      await run([
        { status: "running", text: "Half" },
        { status: "failed", text: "Half an" },
      ])
    ).calls
  ).toEqual([
    ["answer_ask", { entry: 7 }],
    ["answer_ask", { entry: 7, partial: true, text: "Half" }],
  ]);
  expect(answerTextOf(" 🫡\nHi ")).toBe("Hi");
});

test("a run read from T3's store: its latest reply text, and its status", () => {
  const store = join(mkdtempSync(join(tmpdir(), "t3-store-")), "s.sqlite");
  const db = new Database(store);
  db.run(
    "create table orchestration_v2_projection_runs (run_id text, status text)"
  );
  db.run(
    "create table orchestration_v2_projection_messages (run_id text, role text, created_at text, payload_json text)"
  );
  db.run(
    "insert into orchestration_v2_projection_runs values ('r', 'running')"
  );
  const say = (at: string, text: string, role = "assistant") =>
    db.run(
      "insert into orchestration_v2_projection_messages values ('r', ?, ?, ?)",
      [role, at, JSON.stringify({ text })]
    );
  expect(readRun(store, "r")).toEqual({ status: "running", text: undefined });
  say("1", "Let me look.");
  say("2", "His words", "user");
  say("3", "Lunch at 1.");
  expect(readRun(store, "r")).toEqual({
    status: "running",
    text: "Lunch at 1.",
  });
  db.run("update orchestration_v2_projection_runs set status = 'completed'");
  expect(readRun(store, "r").status).toBe("completed");
  db.close();
});

// Regression (4 Dec 2026): "send it on WhatsApp too" right after a card he sent; the turn never named the card.
test("the turn names the cards just before his ask, by time among the talk, with their drafts", () => {
  const message = askMessageOf({
    ...asked,
    cards: [
      {
        answer: {
          at: "2026-12-04T10:00:03.000Z",
          note: null,
          options: ["Send"],
        },
        at: "2026-12-04T09:50:00.000Z",
        drafts: [{ channel: "line", text: "All green.", to: "Team" }],
        ref: "dec_0000000000c1",
        sent: true,
        title: "Send the update in LINE",
      },
    ],
    screen: { open: "matter_000000000001", tab: "thread" },
    words: "Could you also send it on WhatsApp?",
  });
  expect(message).toContain(
    'On his screen as he asked (refs, data): {"open":"matter_000000000001","tab":"thread"}'
  );
  expect(message).toContain(
    '- 2026-12-04T10:00:03.000Z card dec_0000000000c1 "Send the update in LINE": he answered "Send", sent\n  draft to "Team" on line: "All green."'
  );
  expect(message.indexOf("Life answered")).toBeLessThan(
    message.indexOf("card dec_")
  );
});
