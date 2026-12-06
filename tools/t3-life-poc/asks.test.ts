import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  answerArgsOf,
  answerAsk,
  answerTextOf,
  askMessageOf,
  nextAskPollOf,
  Refused,
  type Run,
  readRun,
  resumedMessageOf,
  watchAsks,
} from "./asks";
import type { Delivery } from "./t3-send";

// His asks relayed to the main thread: picked up before the turn, its text sent as it grows, then whole when it ends;
// one nobody waits on, skipped; a turn with no text posts none. Made-up words.

const asked = {
  around: [{ answer: "Hello.", at: "2026-12-04T10:00:00.000Z", words: "Hi" }],
  at: "2026-12-04T10:00:05.000Z",
  entry: 7,
  words: "What's on today?",
};

/**
 * One ask over the turn's reads in order (the last one repeats); `refuseFrom`: the call from which Life refuses;
 * `down`: the calls (1-based) Life can't be reached for.
 */
const run = async (
  reads: Run[],
  refuseFrom = Number.POSITIVE_INFINITY,
  down = new Set<number>(),
  delivery: Delivery = "started"
) => {
  const calls: unknown[] = [];
  const turns: string[] = [];
  const logs: unknown[] = [];
  let i = 0;
  await answerAsk(asked, "thread-1", {
    call: (name, args) => {
      calls.push([name, args]);
      if (down.has(calls.length)) {
        return Promise.reject(new Error("Unable to connect"));
      }
      return calls.length > refuseFrom
        ? Promise.reject(new Refused("answer_ask: Not done"))
        : Promise.resolve({ done: true });
    },
    everyMs: 0,
    log: (l) => logs.push(l),
    read: () => {
      const r = reads[Math.min(i, reads.length - 1)] as Run;
      i += 1;
      return r;
    },
    // No pick-up beats in these runs; a retry after an outage comes at once.
    retryMs: down.size ? 0 : Number.POSITIVE_INFINITY,
    send: (_thread, message) => {
      turns.push(message);
      return Promise.resolve({ delivery, run: "run-1" });
    },
  });
  return { calls, logs, turns };
};

// Regression (4 Dec 2026, review of #2196): steered into running work, the run's last text is that work's status.
test("steered into a running turn: its steps from then on, never the run's text; the session answers by `poc.ts answer`", async () => {
  const { calls, logs } = await run(
    [
      { status: "running", text: "Earlier work.", tools: ["read_day"] },
      { status: "completed", text: "Moved: X. Waits on him: nothing." },
    ],
    Number.POSITIVE_INFINITY,
    new Set(),
    "steered"
  );
  expect(calls).toEqual([
    ["answer_ask", { entry: 7 }],
    ["answer_ask", { entry: 7, step: "read_day" }],
  ]);
  expect(askMessageOf(asked)).toContain(`poc.ts answer ${asked.entry}\``);
  // Regression (4 Dec 2026): a steered ask is never logged answered here ("by the session" was a guess); `poc.ts answer`
  // logs the real one.
  expect(logs.at(-1)).toMatchObject({ answered: null, steered: true });
});

test("a queued ask runs as a turn of its own: answered by its text", async () => {
  const { calls } = await run(
    [{ status: "completed", text: "🫡 Lunch at 1." }],
    Number.POSITIVE_INFINITY,
    new Set(),
    "queued"
  );
  expect(calls.at(-1)).toEqual([
    "answer_ask",
    { entry: 7, text: "Lunch at 1." },
  ]);
});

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
  // A turn with no text is the brief's word for Life down: tried again, three turns at most, never posted.
  const empty = await run([{ status: "completed", text: "🫡 " }]);
  expect(empty.turns).toHaveLength(3);
  expect(empty.calls).toEqual(
    Array.from({ length: 3 }, () => ["answer_ask", { entry: 7 }])
  );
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

test("each new tool the turn calls is a step; its words are sent whole again after it", async () => {
  const { calls } = await run([
    { status: "running", text: undefined, tools: [] },
    { status: "running", text: "🫡 Looking", tools: [] },
    { status: "running", text: "🫡 Looking", tools: ["read_chats"] },
    { status: "running", text: "🫡 Yes,", tools: ["read_chats", "read_inbox"] },
    {
      status: "completed",
      text: "🫡 Yes, at 9.",
      tools: ["read_chats", "read_inbox"],
    },
  ]);
  expect(calls.slice(1)).toEqual([
    ["answer_ask", { entry: 7, partial: true, text: "Looking" }],
    ["answer_ask", { entry: 7, step: "read_chats" }],
    ["answer_ask", { entry: 7, step: "read_inbox" }],
    ["answer_ask", { entry: 7, partial: true, text: "Yes," }],
    ["answer_ask", { entry: 7, text: "Yes, at 9." }],
  ]);
});

test("a step Life refuses (the ask stopped or ended) stops the turn's posting", async () => {
  const { calls } = await run(
    [
      { status: "running", text: undefined, tools: ["read_chats"] },
      {
        status: "running",
        text: "🫡 Yes",
        tools: ["read_chats", "read_inbox"],
      },
      { status: "completed", text: "🫡 Yes.", tools: ["read_chats"] },
    ],
    1
  );
  expect(calls).toEqual([
    ["answer_ask", { entry: 7 }],
    ["answer_ask", { entry: 7, step: "read_chats" }],
  ]);
});

test("a run read from T3's store: its latest reply text, its status, and the tools it called as Life's step names", () => {
  const store = join(mkdtempSync(join(tmpdir(), "t3-store-")), "s.sqlite");
  const db = new Database(store);
  db.run(
    "create table orchestration_v2_projection_runs (run_id text, status text)"
  );
  db.run(
    "create table orchestration_v2_projection_messages (run_id text, role text, created_at text, payload_json text)"
  );
  db.run(
    "create table orchestration_v2_projection_turn_items (run_id text, ordinal integer, type text, payload_json text)"
  );
  db.run(
    "insert into orchestration_v2_projection_runs values ('r', 'running')"
  );
  const say = (at: string, text: string, role = "assistant") =>
    db.run(
      "insert into orchestration_v2_projection_messages values ('r', ?, ?, ?)",
      [role, at, JSON.stringify({ text })]
    );
  expect(readRun(store, "r", "")).toEqual({
    status: "running",
    text: undefined,
    tools: [],
  });
  const item = (ordinal: number, type: string, payload: object) =>
    db.run(
      "insert into orchestration_v2_projection_turn_items values ('r', ?, ?, ?)",
      [ordinal, type, JSON.stringify(payload)]
    );
  item(1, "command_execution", { input: "Preparing workspace" });
  item(3, "dynamic_tool", { toolName: "mcp__Life_MCP__read_chats" });
  item(2, "dynamic_tool", { toolName: "ToolSearch" });
  item(4, "command_execution", { input: "bun poc.ts call read_inbox '{}'" });
  item(5, "command_execution", { input: "ls" });
  item(7, "command_execution", { input: "echo call _x" });
  item(6, "reasoning", { text: "hm" });
  say("1", "Let me look.");
  say("2", "His words", "user");
  say("3", "Lunch at 1.");
  expect(readRun(store, "r", "")).toEqual({
    status: "running",
    text: "Lunch at 1.",
    tools: ["toolsearch", "read_chats", "read_inbox", "shell", "shell"],
  });
  db.run("update orchestration_v2_projection_runs set status = 'completed'");
  // Steered into at "2": only the reply written since is this ask's.
  expect(readRun(store, "r", "2").text).toBe("Lunch at 1.");
  expect(readRun(store, "r", "4").text).toBeUndefined();
  item(8, "dynamic_tool", { startedAt: "5", toolName: "read_day" });
  expect(readRun(store, "r", "5").tools).toEqual(["read_day"]);
  expect(readRun(store, "r", "").status).toBe("completed");
  db.close();
});

// Regression (4 Dec 2026): "send it on WhatsApp too" right after a card he sent; the turn never named the card.
test("the turn names the decisions just before his ask, by time among the talk, with their drafts", () => {
  const message = askMessageOf({
    ...asked,
    decisions: [
      {
        answer: {
          at: "2026-12-04T10:00:03.000Z",
          note: null,
          options: ["Send"],
        },
        at: "2026-12-04T09:50:00.000Z",
        draft: { channel: "line", text: "All green.", to: "Team" },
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

// Regression (4 Dec 2026): Life restarted while T3 answered his ask; T3's reads failed ("I can't do that right now"),
// and its answer, posted while Life was down, was lost. Now Life down is never an end.
test("Life down during the turn: its words tried again until Life is back, then one more turn answers, whole", async () => {
  const { calls, turns } = await run(
    [
      { status: "running", text: "🫡 I can't" },
      { status: "completed", text: "🫡 I can't do that right now." },
      {
        status: "completed",
        text: "Drafted the WhatsApp update: tap to send.",
      },
    ],
    Number.POSITIVE_INFINITY,
    new Set([2, 3])
  );
  expect(turns.length).toBe(2);
  expect(turns[1]).toBe(resumedMessageOf(asked));
  expect(calls.at(-1)).toEqual([
    "answer_ask",
    { entry: 7, text: "Drafted the WhatsApp update: tap to send." },
  ]);
  expect(calls).not.toContainEqual([
    "answer_ask",
    { entry: 7, text: "I can't do that right now." },
  ]);
});

test("a final answer Life can't take while down is tried again until it does", async () => {
  const { calls } = await run(
    [{ status: "completed", text: "Lunch at 1." }],
    Number.POSITIVE_INFINITY,
    new Set([2])
  );
  expect(calls.at(-1)).toEqual([
    "answer_ask",
    { entry: 7, text: "Lunch at 1." },
  ]);
});

// Regression (4 Dec 2026): "Remy is taking care of that" on a matter's card; T3 answered the card only and the matter
// stayed open, so its "your move" could come back.
test("words with an item open must change its matter, not only the card", () => {
  expect(
    askMessageOf({ ...asked, screen: { open: "dec_1", tab: "thread" } })
  ).toContain("must change it, never only the card");
  expect(
    askMessageOf({ ...asked, screen: { open: "dec_1", tab: "thread" } })
  ).toContain("Not now: `matter-later`");
  expect(askMessageOf(asked)).not.toContain("must change it");
});

// Review of #2156: Life restarted between two pick-up beats; T3 ended its turn with no text, as its brief says, or with
// words about Life being down that Life, still down, could not take. Either way one more turn answers.
test("a turn ended empty while Life restarted, or whose answer Life was down for, gets one more turn", async () => {
  const empty = await run([
    { status: "completed", text: "" },
    { status: "completed", text: "Lunch at 1." },
  ]);
  expect(empty.turns).toEqual([expect.any(String), resumedMessageOf(asked)]);
  expect(empty.calls.at(-1)).toEqual([
    "answer_ask",
    { entry: 7, text: "Lunch at 1." },
  ]);
  const cut = await run(
    [
      { status: "completed", text: "I can't reach Life." },
      { status: "completed", text: "Lunch at 1." },
    ],
    Number.POSITIVE_INFINITY,
    new Set([2])
  );
  expect(cut.turns).toHaveLength(2);
  expect(cut.calls.at(-1)).toEqual([
    "answer_ask",
    { entry: 7, text: "Lunch at 1." },
  ]);
});

// Regression (4 Dec 2026): his ask 61 started a T3 thread that ended with a question to him in a thread he never reads.
test("work started from his ask is told to bring its result back under it, by the follow-up command", () => {
  expect(askMessageOf(asked)).toContain(
    `poc.ts follow-up ${asked.entry}\` with that Markdown on stdin`
  );
  expect(askMessageOf(asked)).toContain(
    "never ends in a thread he doesn't read"
  );
});

test("a follow-up's arguments: his ask's entry, T3's salute off; a follow-up in the talk reads as Life's", () => {
  expect(answerArgsOf("61", "🫡 Found it: which way?", true)).toEqual({
    entry: 61,
    follows: true,
    text: "Found it: which way?",
  });
  expect(answerArgsOf("61", "Lunch at 1.", false)).toEqual({
    entry: 61,
    text: "Lunch at 1.",
  });
  expect(() => answerArgsOf("x", "Hi", true)).toThrow("<entry>");
  expect(() => answerArgsOf("61", "🫡 ", false)).toThrow("<entry>");
  expect(
    askMessageOf({
      ...asked,
      around: [{ answer: "Found it: which way?", at: asked.at, words: null }],
    })
  ).toContain('Life followed up: "Found it: which way?"');
});

// Regression (4 Dec 2026): a family member's asks were listed from his inbox as if her chat had been read.
test("his ask's turn says what it read, never a check it didn't make, and does simple work in the ask", () => {
  const message = askMessageOf(asked);
  expect(message).toContain("Never say you checked what you didn't read");
  expect(message).toContain("I haven't opened the chat");
  expect(message).toContain("sees each tool you call as Life's progress");
  expect(message).not.toContain("seconds, not minutes");
});

test("his ask opens with its answer, a card it asked linked after, never retold", () => {
  const message = askMessageOf(asked);
  expect(message).toContain("open with the answer to the question he asked");
  expect(message).toContain("Never restate what a card shows");
});

// Regression (long-poll-wait, 6 Dec 2026): his asks were polled every second all day. Held past the newest ask taken,
// unheld while one refused at pick-up still waits (so it is taken again within a second).
test("long-poll-wait: his asks' next poll is held past the newest taken, unheld while a refused one waits", () => {
  expect(nextAskPollOf(new Set(), new Set())).toEqual({
    cursor: undefined,
    wait: 50_000,
  });
  expect(nextAskPollOf(new Set([3, 9, 4]), new Set())).toEqual({
    cursor: "9",
    wait: 50_000,
  });
  expect(nextAskPollOf(new Set([9]), new Set([4]))).toEqual({
    cursor: "9",
    wait: 0,
  });
});

test("long-poll-wait: a pick-up refused while the next poll is held ends that poll; the ask is polled again unheld", async () => {
  const stop = new AbortController();
  const polls: { cursor: string | undefined; wait: number }[] = [];
  const ask = { data: { entry: 7, words: "Made-up ask" } };
  let third: () => void = () => undefined;
  const thirdPoll = new Promise<void>((done) => {
    third = done;
  });
  watchAsks({
    // Refused after the next poll is already held.
    call: async () => {
      await Bun.sleep(1500);
      throw new Refused("answer_ask: not waiting yet");
    },
    dir: mkdtempSync(join(tmpdir(), "asks-")),
    main: () => "thread-1",
    poll: (cursor: string | undefined, wait: number, signal: AbortSignal) => {
      polls.push({ cursor, wait });
      if (polls.length === 3) {
        third();
      }
      if (polls.length === 1 || wait === 0) {
        return Promise.resolve({ events: [ask] });
      }
      // Held: only its abort ends it.
      return new Promise((_, fail) =>
        signal.addEventListener("abort", () => fail(new Error("aborted")))
      );
    },
    send: () => Promise.resolve({ delivery: "steered" }) as never,
    stop: stop.signal,
    store: ":memory:",
  });
  const started = Date.now();
  await thirdPoll;
  stop.abort();
  expect(Date.now() - started).toBeLessThan(2500);
  // First unheld (nothing taken), then held past entry 7, then (refused) unheld again within a second or so.
  expect(polls.slice(0, 3)).toEqual([
    { cursor: undefined, wait: 50_000 },
    { cursor: "7", wait: 50_000 },
    { cursor: undefined, wait: 0 },
  ]);
});
