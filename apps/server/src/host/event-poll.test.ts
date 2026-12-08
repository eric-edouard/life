import { Database } from "bun:sqlite";
import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as fileTrigger from "../core/file-trigger";
import { appendJsonl } from "../core/files";
import {
  CHAT_CHANGES,
  CHAT_CHANGES_WRITTEN,
  DESK_STORE,
  DESK_WRITTEN,
} from "../core/paths";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as platform from "../core/platform";
import { setSettings } from "../core/settings";
import { askFilePathOf } from "../desk-store/ask-files";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as channels from "../events/channel-events-poll";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as events from "../events/events";
import {
  DECISIONS,
  DECISIONS_VERSION,
  Line,
} from "../memory/decisions/agent-question-lines";
import { withdrawDeletedDecisions } from "../memory/decisions/agent-questions";
import { answerAgentQuestion } from "../memory/decisions/answer-agent-question";
import { recordDelivered } from "../memory/decisions/decision-delivery";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as visibility from "../memory/visibility";
import { MESSAGES_ARRIVED } from "../sources/archived";
import { CHAT_MARKS } from "./chat-marks";
import { openChatChanges, recordChatChanges } from "./chat-sync";
import { pollEvents, pollEventsHeld } from "./event-poll";

// `ask.received`: every ask of his still waiting (asked within 30 min), on every poll, for the answerer alone, each with
// his words, the talk and cards just before, and his screen. A made-up thread.

const own = spyOn(platform, "isOwnLife").mockReturnValue(true);
const realOnFileChange = fileTrigger.onFileChange;
/**
 * Every held poll's file trigger as it asked for it, and each of its runs (`byFallback`). Its fallback is then put 10 min
 * off: a hold answered before its deadline was answered by its watch.
 */
let triggers: Parameters<typeof fileTrigger.onFileChange>[0][] = [];
let triggerRuns: boolean[] = [];
const watchOnly = spyOn(fileTrigger, "onFileChange").mockImplementation((t) => {
  triggers.push(t);
  return realOnFileChange({
    ...t,
    fallbackMs: 10 * 60_000,
    run: (byFallback) => {
      triggerRuns.push(byFallback);
      return t.run(byFallback);
    },
  });
});
let db: Database;
beforeEach(() => {
  triggers = [];
  triggerRuns = [];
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
  watchOnly.mockRestore();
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
const T3_TEST = { id: "t3-test", kind: "agent" } as const;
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
        decisions: [],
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
  await answerAgentQuestion(id, ["skip"], undefined, { via: "connector" });
  withdrawDeletedDecisions([gone]);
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
  expect(e?.data).toHaveProperty("decisions", [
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

// Gap of 5 Dec 2026: with no agent to take it, a confirmed arrival went to no one. The answerer polls the ones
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

// Regression (long-poll-wait, 6 Dec 2026): his T3 trial polled every second (273k polls a day, 0.06% with an event).
// A held poll answers when the desk writes its signal, at its deadline, or when the caller goes.
const entryOf = (e: { data: unknown }) => (e.data as { entry: number }).entry;
/** A hold long past any answer its watch brings, even under load: answered before it, the watch answered (the fallback is off). */
const LONG_HOLD_MS = 60_000;
/** The last hold watched `file` with its real 10 s fallback, and its watch ran after its first read (the fallback is off). */
const expectWatchAnswered = (file: string) => {
  const t = triggers.at(-1);
  expect([t?.dir, t?.named(basename(file)), t?.fallbackMs]).toEqual([
    dirname(file),
    true,
    10_000,
  ]);
  expect(triggerRuns).not.toContain(true);
  expect(triggerRuns.length).toBeGreaterThanOrEqual(2);
};
/** Touches `file` every 200 ms until `answer` settles: a fresh watch misses a change made before it is live. */
const signalUntil = async (file: string, answer: Promise<unknown>) => {
  const touch = () => {
    const now = new Date();
    utimesSync(file, now, now);
  };
  touch();
  const every = setInterval(touch, 200);
  await answer.catch(() => undefined).finally(() => clearInterval(every));
};
const held = (
  cursor: string | null,
  wait: number,
  abort = new AbortController().signal
) =>
  pollEventsHeld(
    { arguments: {}, cursor, name: "ask.received", wait },
    "t3-test",
    T3_TEST,
    abort
  );

test(
  "long-poll-wait: a held ask poll answers as soon as the desk's signal is written, not before",
  async () => {
    const started = performance.now();
    const answer = held(null, LONG_HOLD_MS);
    await Bun.sleep(200);
    const id = entry("Held?");
    writeFileSync(DESK_WRITTEN, "");
    await signalUntil(DESK_WRITTEN, answer);
    const r = await answer;
    const took = performance.now() - started;
    expect(r.events.map(entryOf)).toEqual([id]);
    expect(took).toBeGreaterThan(190);
    expect(took).toBeLessThan(LONG_HOLD_MS);
    expectWatchAnswered(DESK_WRITTEN);
  },
  2 * LONG_HOLD_MS
);

test(
  "long-poll-wait: an ask the caller already has holds it to the deadline; a newer one answers with every waiting ask",
  async () => {
    const old = entry("Already had");
    const started = performance.now();
    const stale = await held(String(old), 300);
    expect(performance.now() - started).toBeGreaterThan(290);
    // At the deadline: every ask still waiting, as an unheld poll gives.
    expect(stale.events.map(entryOf)).toEqual([old]);
    const answer = held(String(old), LONG_HOLD_MS);
    await Bun.sleep(100);
    const fresh = entry("New");
    writeFileSync(DESK_WRITTEN, "");
    await signalUntil(DESK_WRITTEN, answer);
    expect((await answer).events.map(entryOf)).toEqual([old, fresh]);
    expect(performance.now() - started).toBeLessThan(LONG_HOLD_MS + 300);
    expectWatchAnswered(DESK_WRITTEN);
  },
  2 * LONG_HOLD_MS
);

test(
  "long-poll-wait: a held poll ends when its caller goes; without `wait` it answers at once",
  async () => {
    const gone = new AbortController();
    const started = performance.now();
    const answer = held(null, LONG_HOLD_MS, gone.signal);
    await Bun.sleep(100);
    gone.abort();
    expect((await answer).events).toEqual([]);
    expect(performance.now() - started).toBeLessThan(LONG_HOLD_MS);
    // Unheld: it answers with no signal, deadline or abort to end it.
    await pollEventsHeld(
      { arguments: {}, cursor: null, name: "ask.received" },
      "t3-test",
      T3_TEST,
      new AbortController().signal
    );
  },
  2 * LONG_HOLD_MS
);

test(
  "long-poll-wait: a held decisions poll answers when his answer's line is written, from the cursor it carried",
  async () => {
    const id = "dec_0000000000d1";
    const at = new Date(Date.now() - 60_000);
    appendJsonl(DECISIONS, Line, [
      {
        asker: "t3-test",
        at: at.toISOString(),
        context: "",
        deadline: new Date(Date.now() + 86_400_000).toISOString(),
        id,
        kind: "asked",
        links: [],
        onSilence: null,
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
        question: "Go?",
        schemaVersion: DECISIONS_VERSION,
        title: "Go",
      },
    ]);
    recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, at);
    const first = await pollEvents(
      { arguments: {}, cursor: null, name: "decision.answered" },
      "t3-test",
      T3_TEST
    );
    const started = performance.now();
    const answer = pollEventsHeld(
      {
        arguments: {},
        cursor: first.cursor,
        name: "decision.answered",
        wait: LONG_HOLD_MS,
      },
      "t3-test",
      T3_TEST,
      new AbortController().signal
    );
    await Bun.sleep(200);
    await answerAgentQuestion(id, ["yes"], undefined, { via: "connector" });
    await signalUntil(DECISIONS, answer);
    const r = await answer;
    expect(r.events.map((e) => e.name)).toEqual(["decision.answered"]);
    expect(performance.now() - started).toBeLessThan(LONG_HOLD_MS);
    expectWatchAnswered(DECISIONS);
  },
  2 * LONG_HOLD_MS
);

test("long-poll-wait: a hold's reads never overlap; its deadline during a read answers that read", async () => {
  let busy = 0;
  let most = 0;
  const slow = spyOn(events, "pollMessagesReceived").mockImplementation(
    async () => {
      busy += 1;
      most = Math.max(most, busy);
      await Bun.sleep(400);
      busy -= 1;
      return {
        cursor: "c1",
        events: [],
        hasMore: false,
        nextPollMs: 1000,
        resultType: "complete",
        truncated: false,
      } as never;
    }
  );
  try {
    const r = await pollEventsHeld(
      { arguments: {}, cursor: null, name: "message.received", wait: 300 },
      "t3-test",
      T3_TEST,
      new AbortController().signal
    );
    // Its deadline came during the one read, and that read answered: no second one began.
    expect(r.cursor).toBe("c1");
    expect(slow).toHaveBeenCalledTimes(1);
    expect(most).toBe(1);
  } finally {
    slow.mockRestore();
  }
});

// long-poll-wait: a hold reads again and again over up to 50 s; what its reader must not be handed is read fresh at each,
// never kept from the hold's start.
test("long-poll-wait: a deletion made while a poll is held hides its words from the hold's next read", async () => {
  const before = { names: [] } as never;
  const after = { names: ["the made-up secret"] } as never;
  let deletions = before;
  const hidden = spyOn(visibility, "hiddenFor").mockImplementation(
    () => deletions
  );
  let isArrived = false;
  const read = spyOn(channels, "pollChannelEvents").mockImplementation(
    // A call about the hidden words, once it arrives, handed only while nothing hides them.
    async (_p, hiddenOf) =>
      ({
        cursor: "c",
        events:
          isArrived && hiddenOf() !== after
            ? [{ eventId: "call_made_up", name: "call.ended" }]
            : [],
        hasMore: false,
        nextPollMs: 1000,
        resultType: "complete",
        truncated: false,
      }) as never
  );
  try {
    const polling = pollEventsHeld(
      { arguments: {}, cursor: null, name: "call.ended", wait: 300 },
      "t3-test",
      T3_TEST,
      new AbortController().signal
    );
    await Bun.sleep(100);
    // Deleted, then the call arrives: the read at the deadline must not hand it.
    deletions = after;
    isArrived = true;
    expect((await polling).events).toEqual([]);
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(hidden).toHaveBeenLastCalledWith(T3_TEST);
  } finally {
    hidden.mockRestore();
    read.mockRestore();
  }
});

test(
  "messages-arrived-stamp: a held message poll answers when the archive marks a message arrived, not at its 10 s re-poll",
  async () => {
    let isArrived = false;
    const read = spyOn(events, "pollMessagesReceived").mockImplementation(
      async () =>
        ({
          cursor: isArrived ? "c2" : "c1",
          events: isArrived
            ? [{ eventId: "m1", name: "message.received" }]
            : [],
          hasMore: false,
          nextPollMs: 1000,
          resultType: "complete",
          truncated: false,
        }) as never
    );
    try {
      mkdirSync(dirname(MESSAGES_ARRIVED), { recursive: true });
      const started = performance.now();
      const answer = pollEventsHeld(
        {
          arguments: {},
          cursor: null,
          name: "message.received",
          wait: LONG_HOLD_MS,
        },
        "t3-test",
        T3_TEST,
        new AbortController().signal
      );
      await Bun.sleep(200);
      isArrived = true;
      writeFileSync(MESSAGES_ARRIVED, "");
      await signalUntil(MESSAGES_ARRIVED, answer);
      expect((await answer).cursor).toBe("c2");
      expect(performance.now() - started).toBeLessThan(LONG_HOLD_MS);
      expectWatchAnswered(MESSAGES_ARRIVED);
    } finally {
      read.mockRestore();
    }
  },
  2 * LONG_HOLD_MS
);

// chat-changed-wakes-on-stamp: `chat-sync` holds `chat-changes.sqlite` open, so its `-wal` is never heard; it rewrites a
// stamp after each commit, and his app's held `chat.changed` poll wakes on it (or on the marks or the decisions).
test("chat-changed-wakes-on-stamp: a commit through a held-open WAL then the stamp answers the held poll within 1 s; no stamp, no wake; never an agent's", async () => {
  const OWNER_READER = { kind: "owner" } as const;
  for (const end of ["", "-wal", "-shm"]) {
    rmSync(`${CHAT_CHANGES}${end}`, { force: true });
  }
  const writer = openChatChanges(CHAT_CHANGES);
  const deps = { now: () => Date.now(), stamp: CHAT_CHANGES_WRITTEN };
  const chatChanged = (cursor: string | null, wait?: number) =>
    pollEventsHeld(
      { arguments: {}, cursor, name: "chat.changed", wait },
      undefined,
      OWNER_READER,
      new AbortController().signal
    );
  try {
    const start = await chatChanged(null);
    // No stamp: the commit alone (its WAL held open) wakes nothing before the deadline.
    const quietFrom = performance.now();
    const quiet = chatChanged(start.cursor, 800);
    await Bun.sleep(200);
    writer.run(
      "insert into changes (at, chat, source, changes) values ('2026-12-09T10:00:00.000Z', 'chat:line|!a', 'line', '[\"message\"]')"
    );
    const waited = await quiet;
    expect(performance.now() - quietFrom).toBeGreaterThan(780);
    expect(waited.events.map((e) => e.data)).toEqual([
      expect.objectContaining({ changes: ["message"] }),
    ]);
    // Read at its deadline: its files were the stamp, the marks and the decisions, never the -wal.
    const watched = triggers.slice(-2);
    const isWatched = (file: string) =>
      watched.some((t) => t.dir === dirname(file) && t.named(basename(file)));
    expect(
      [CHAT_CHANGES_WRITTEN, CHAT_MARKS, DECISIONS, `${CHAT_CHANGES}-wal`].map(
        isWatched
      )
    ).toEqual([true, true, true, false]);
    const hold = chatChanged(waited.cursor, LONG_HOLD_MS);
    await Bun.sleep(200);
    const wrote = performance.now();
    recordChatChanges(writer, deps, [
      { changes: ["receipt"], chat: "chat:line|!a", source: "line" },
    ]);
    const r = await hold;
    expect(performance.now() - wrote).toBeLessThan(1000);
    expect(r.events.map((e) => e.data)).toEqual([
      expect.objectContaining({ changes: ["receipt"], chat: "chat:line|!a" }),
    ]);
    await expect(
      pollEvents(
        { arguments: {}, cursor: null, name: "chat.changed" },
        "t3-test",
        T3_TEST
      )
    ).rejects.toThrow("his own app's");
  } finally {
    writer.close();
  }
});
