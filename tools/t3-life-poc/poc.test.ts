// Proof of concept: not part of Life (README.md). The watcher's decisions without the connector or T3.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asDataOf } from "@life/server/src/core/data-tag";
import { Refused } from "./asks";
import { answerOf, type Polled, readJson, writeJson } from "./connector";
import { pollsOf } from "./event-routes";
import {
  afterWaitOf,
  isReadOf,
  liveRefusalsOf,
  missedOf,
  type Reads,
  untilNews,
  untoldOf,
  watchSaved,
} from "./held-polls";
import { isDue, type State, streamsOf, waitReadsOf } from "./poc";
import { holdChangesOf, readHisMessages } from "./step-ins";
import { summaryOf, unwokenOf, type Wake, wakesOfDay } from "./wakes";

const fresh = (): State => ({
  cursors: {},
  fired: {},
  held: {},
  refused: {},
});
test("a deadline wakes once", () => {
  const wait = { until: "2030-01-01T00:00:00Z" };
  const after = Date.parse("2030-01-01T00:00:01Z");
  expect(isDue(wait, undefined, after - 2000)).toBe(false);
  expect(isDue(wait, undefined, after)).toBe(true);
  expect(isDue(wait, wait.until, after)).toBe(false);
  expect(isDue({}, undefined, after)).toBe(false);
});

test("the summary counts wakes per day, thread and cause", () => {
  expect(
    summaryOf([
      {
        at: "2030-01-01T08:00:00Z",
        cause: "message",
        events: ["e1"],
        lagMs: 4000,
        thread: "t1",
      },
      {
        at: "2030-01-01T09:00:00Z",
        cause: "message",
        events: ["e2"],
        lagMs: 8000,
        thread: "t1",
      },
      {
        at: "2030-01-01T10:00:00Z",
        cause: "deadline",
        events: [],
        thread: "t1",
      },
    ])
  ).toEqual([
    "2030-01-01  t1  message  2 wakes  lag median 8s, max 8s",
    "2030-01-01  t1  deadline  1 wakes",
  ]);
});

test("his holds on owned matters: logged when they begin and end, once each", () => {
  const s = fresh();
  const threads = () => ["t1"];
  expect(holdChangesOf(s.held, { m1: undefined }, threads, "x")).toEqual([]);
  expect(
    holdChangesOf(s.held, { m1: "2030-01-01T08:00:00Z" }, threads, "x")
  ).toEqual([
    { at: "2030-01-01T08:00:00Z", kind: "took", matter: "m1", threads: ["t1"] },
  ]);
  expect(
    holdChangesOf(s.held, { m1: "2030-01-01T08:00:00Z" }, threads, "x")
  ).toEqual([]);
  expect(
    holdChangesOf(s.held, { m1: undefined }, threads, "2030-01-02T00:00:00Z")
  ).toEqual([
    {
      at: "2030-01-02T00:00:00Z",
      kind: "handed_back",
      matter: "m1",
      threads: ["t1"],
    },
  ]);
});

test("his own messages: only his typing in this POC's sessions, after the cursor", () => {
  const path = join(mkdtempSync(join(tmpdir(), "poc-")), "store.sqlite");
  const db = new Database(path);
  db.run(
    "create table orchestration_v2_projection_threads (thread_id text, project_id text, title text)"
  );
  db.run(
    "create table orchestration_v2_projection_messages (message_id text, thread_id text, role text, created_at text, payload_json text)"
  );
  db.run(
    "insert into orchestration_v2_projection_threads values ('t1', 'p', 'Life: errand'), ('t2', 'p', 'Other'), ('t3', 'q', 'Life: x')"
  );
  const msg = (id: string, thread: string, at: string, by: string) =>
    db.run(
      "insert into orchestration_v2_projection_messages values (?, ?, 'user', ?, ?)",
      [id, thread, at, JSON.stringify({ createdBy: by, text: `hi ${id}` })]
    );
  msg("a", "t1", "2030-01-01T01:00:00Z", "user");
  msg("b", "t1", "2030-01-01T02:00:00Z", "agent");
  msg("c", "t2", "2030-01-01T03:00:00Z", "user");
  msg("d", "t3", "2030-01-01T04:00:00Z", "user");
  msg("e", "t1", "2030-01-01T05:00:00Z", "user");
  db.close();
  expect(readHisMessages(path, "p", "").map((m) => m.text)).toEqual([
    "hi a",
    "hi e",
  ]);
  expect(readHisMessages(path, "p", "2030-01-01T01:00:00Z")).toEqual([
    {
      at: "2030-01-01T05:00:00Z",
      kind: "typed",
      text: "hi e",
      thread: "t1",
      title: "Life: errand",
    },
  ]);
});

test("a wait's cost: the message wakes of its thread in the last 24 hours", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  const w = (at: string, cause: Wake["cause"], thread = "t1"): Wake => ({
    at,
    cause,
    events: [],
    thread,
  });
  const wakes = [
    w("2026-12-03T11:00:00Z", "message"),
    w("2026-12-04T09:00:00Z", "message"),
    w("2026-12-04T10:00:00Z", "deadline"),
    w("2026-12-04T11:00:00Z", "message", "t2"),
    w("2026-12-04T11:30:00Z", "message"),
  ];
  expect(wakesOfDay(wakes, "t1", now)).toBe(2);
});

test("a filter polls its events: payments alone their own, a chat its messages and calls, words its messages only", () => {
  const names = (f: Record<string, unknown>) =>
    pollsOf(f).map((p) => [p.name, p.args]);
  expect(
    names({ above: 100, channels: ["payments"], quantity: "eur_out" })
  ).toEqual([["payment.booked", { above: 100, quantity: "eur_out" }]]);
  expect(names({ chat: "1@s.whatsapp.net" })).toEqual([
    ["message.received", { chat: "1@s.whatsapp.net" }],
    ["call.ended", { chat: "1@s.whatsapp.net" }],
  ]);
  expect(names({ channels: ["mail", "whatsapp"], person: "Test Ana" })).toEqual(
    [
      [
        "message.received",
        { channels: ["mail", "whatsapp"], person: "Test Ana" },
      ],
      ["call.ended", { channels: ["whatsapp"], person: "Test Ana" }],
    ]
  );
  expect(names({ channels: ["mail"], person: "Test Ana" })).toHaveLength(1);
  expect(names({ chat: "x", text_matches: "zort" })).toHaveLength(1);
  expect(names({ channels: ["phone"], person: "Test Ana" })).toEqual([
    ["call.ended", { channels: ["phone"], person: "Test Ana" }],
  ]);
});

test("a mixed filter polls each event channel that can match it, without a message's keys, and its apps as before", () => {
  const names = (f: Record<string, unknown>) =>
    pollsOf(f).map((p) => [p.name, p.args]);
  expect(
    names({
      channels: ["whatsapp", "voice", "payments"],
      from_me: false,
      person: "Test Ana",
    })
  ).toEqual([
    ["conversation.recorded", { person: "Test Ana" }],
    [
      "message.received",
      { channels: ["whatsapp"], from_me: false, person: "Test Ana" },
    ],
    ["call.ended", { channels: ["whatsapp"], person: "Test Ana" }],
  ]);
  expect(names({ channels: ["voice"], chat: "x" })).toEqual([]);
});

test("an event already woken for a thread is never sent to it again (a crash before the state's save)", () => {
  const at = "2030-01-01T00:00:00Z";
  const wakes: Wake[] = [
    { at, cause: "message", events: ["e1"], thread: "t1" },
  ];
  expect(unwokenOf(wakes, "t1", ["e1", "e2"])).toEqual(["e2"]);
  expect(unwokenOf(wakes, "t2", ["e1"])).toEqual(["e1"]);
});

// long-poll-wait (6 Dec 2026): the watcher slept 5 s between ticks, polling every stream each time. It now waits on held
// polls: the first answer ends the wait and ends the others; one Life refuses never does.
test("long-poll-wait: the wait ends on the first held poll's news, aborting the rest; a refused one never ends it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "waits-"));
  const never = new Promise<"saved">(() => undefined);
  const aborted: boolean[] = [];
  const held = {
    hold: (signal: AbortSignal) =>
      new Promise<Polled>((_, fail) =>
        signal.addEventListener("abort", () => {
          aborted.push(true);
          fail(new Error("aborted"));
        })
      ),
    key: "held",
  };
  const refused = {
    hold: () => Promise.reject(new Refused("events/poll: no such person")),
    key: "refused",
  };
  const page = (n: number): Polled => ({
    cursor: "c",
    events: Array.from({ length: n }, (_, i) => ({
      data: {},
      eventId: `e${i}`,
      name: "message.received",
      timestamp: "2026-12-06T12:00:00.000Z",
    })),
    hasMore: false,
  });
  // tick-reads-news: a hold that ends empty (its deadline) holds again; the one with news is the only stream named.
  let holds = 0;
  const emptyThenNews = {
    hold: async () => {
      holds += 1;
      await Promise.resolve();
      return page(holds < 3 ? 0 : 1);
    },
    key: "messages",
  };
  expect(await untilNews([held, refused, emptyThenNews], 5000, never)).toEqual({
    ended: "news",
    news: ["messages"],
  });
  expect(holds).toBe(3);
  expect(aborted).toEqual([true]);
  // A refusal its session has not heard is news: the tick reads that stream and tells it.
  const newlyRefused = { ...refused, isNewRefusal: () => true };
  expect(await untilNews([held, newlyRefused], 5000, never)).toEqual({
    ended: "news",
    news: ["refused"],
  });
  // Only one it has heard (no `isNewRefusal`, or false): the deadline ends it.
  const started = Date.now();
  expect((await untilNews([refused], 200, never)).ended).toBe("due");
  expect(Date.now() - started).toBeGreaterThanOrEqual(190);
  // Life down: at once (the watcher's own pace keeps ticks apart).
  expect(
    (
      await untilNews(
        [{ hold: () => Promise.reject(new Error("fetch failed")), key: "x" }],
        5000,
        never
      )
    ).ended
  ).toBe("down");
  // A wait saved after the watch was armed but before the hold began (while the tick read the waits) still ends it.
  const saving = watchSaved(folder);
  writeFileSync(join(folder, "thread.json"), "{}");
  expect(await untilNews([held], 5000, saving.saved())).toEqual({
    ended: "saved",
    news: [],
  });
  saving.close();
  // No folder: no throw, the deadline still comes.
  const missing = watchSaved(join(folder, "none"));
  expect((await untilNews([], 50, missing.saved())).ended).toBe("due");
  missing.close();
});

// Regression (tick-reads-news, 6 Dec 2026): each tick read every held stream again, 909 unheld polls in 27 min on top of
// the held ones. A tick reads only the streams whose hold brought news, any with no cursor yet, and every one on the
// fallback (or after Life was down).
test("tick-reads-news: a tick reads the streams with news, a new one, and all on the fallback", () => {
  const news = new Set(["decision:decision.answered"]);
  const held: Reads = { heldUntil: undefined, isFull: false, news };
  expect(isReadOf(held, "decision:decision.answered", false)).toBe(true);
  expect(isReadOf(held, "arrivals", false)).toBe(false);
  expect(isReadOf(held, "arrivals", true)).toBe(true);
  expect(
    isReadOf({ heldUntil: undefined, isFull: true, news }, "arrivals", false)
  ).toBe(true);
  // The fallback reads every stream; a miss is only what it finds where no hold brought news, from while they listened.
  const heldUntil = Date.parse("2026-12-06T12:10:00Z");
  const fallback: Reads = { heldUntil, isFull: true, news };
  const events = [
    { timestamp: "2026-12-06T12:05:00Z" },
    // In the tick's own gap, after the holds stopped: the next hold's, not a miss.
    { timestamp: "2026-12-06T12:09:30Z" },
  ];
  expect(isReadOf(fallback, "arrivals", false)).toBe(true);
  expect(missedOf(fallback, "arrivals", "c2", events)).toBe(1);
  expect(missedOf(fallback, "decision:decision.answered", "c1", events)).toBe(
    0
  );
  expect(missedOf(fallback, "arrivals", undefined, events)).toBe(0);
  expect(missedOf({ ...held, heldUntil }, "arrivals", "c2", events)).toBe(0);
  expect(
    missedOf({ ...fallback, heldUntil: undefined }, "arrivals", "c2", events)
  ).toBe(0);
});

// long-poll-wait (6 Dec 2026): the watcher reads the waits outside its tick; a wait saved in place by another process
// could be read half-written and end the watcher. A JSON file is replaced whole (a rename), never written in place.
test("long-poll-wait: a saved JSON file replaces the old one whole, never written in place, nothing left aside", () => {
  const folder = mkdtempSync(join(tmpdir(), "waits-"));
  const path = join(folder, "thread.json");
  writeJson(path, { until: "2026-12-06T10:00:00Z" });
  const before = statSync(path).ino;
  writeJson(path, { until: "2026-12-06T11:00:00Z" });
  expect(statSync(path).ino).not.toBe(before);
  expect(readJson(path, {})).toEqual({ until: "2026-12-06T11:00:00Z" });
  expect(readdirSync(folder)).toEqual(["thread.json"]);
});

// Regression (tick-reads-news, 6 Dec 2026): refusals were kept per thread, so a wait with two refused streams told one,
// then the other's hold came back as news, its read refused the first again: a tick every 15 s. Each stream keeps its own.
test("tick-reads-news: each refused stream is told once, two in one wait never undo each other", () => {
  const chat = { key: 't1:{"chat":"a"}', why: "no such chat" };
  const person = { key: 't1:{"person":"b"}', why: "no such person" };
  const ledger: Record<string, string> = {};
  expect(untoldOf([chat, person], ledger)).toEqual([chat, person]);
  ledger[chat.key] = chat.why;
  ledger[person.key] = person.why;
  expect(untoldOf([chat, person], ledger)).toEqual([]);
  // A new reason on one stream is told again; the other stays heard.
  const closed = { ...chat, why: "chat closed" };
  expect(untoldOf([closed, person], ledger)).toEqual([closed]);
});

// tick-reads-news: what a tick reads of a wait, across ticks. A refused stream never gets a cursor; once its refusal is
// told it waits for the fallback like any held stream, never read every tick.
test("tick-reads-news: a wait's streams a tick reads: news, new ones, the slow ones on the minute, a told refusal only on the fallback", () => {
  const wait = { events: [{ chat: "a" }, { person: "b" }] };
  const keys = (at: State, reads: Reads, slow: boolean) =>
    waitReadsOf(at, "t1", wait, reads, slow).map((s) => s.key);
  const streams = keys(
    fresh(),
    { heldUntil: undefined, isFull: true, news: new Set() },
    true
  );
  const [chat, person] = streams.filter((k) => !k.includes("call.ended"));
  if (!(chat && person)) {
    throw new Error("a wait on a chat and a person holds two message streams");
  }
  const state: State = {
    ...fresh(),
    cursors: { [chat]: "c1" },
    refused: { [person]: "no such person" },
  };
  const quiet: Reads = { heldUntil: undefined, isFull: false, news: new Set() };
  expect(keys(state, quiet, false)).toEqual([]);
  expect(keys(state, { ...quiet, news: new Set([chat]) }, false)).toEqual([
    chat,
  ]);
  // The minute also reads the streams not held (calls of a chat or person).
  expect(keys(state, quiet, true).every((k) => k.includes("call.ended"))).toBe(
    true
  );
  // The fallback, and the tick after Life was down, read every stream of the wait, those not held too.
  expect(keys(state, { ...quiet, isFull: true }, false)).toEqual(streams);
  // Never refused and no cursor yet: new, read now.
  expect(keys({ ...state, refused: {} }, quiet, false)).toEqual([person]);
  // A refusal of a stream no wait holds any more is forgotten.
  expect(
    liveRefusalsOf({ ...state.refused, "t1:gone": "no such chat" }, streams)
  ).toEqual(state.refused);
});

// tick-reads-news: a refused stream has no cursor; held from none, a hold starts at its own now and the first read
// after it starts past what it brought, losing the very message. Only a stream with a cursor is held; the fallback
// reads a refused one, which gives it its cursor once Life accepts it.
test("tick-reads-news: only a stream with a cursor is held; a refused one recovers through the fallback's read", () => {
  const wait = { events: [{ chat: "a" }, { person: "b" }] };
  const all: Reads = { heldUntil: undefined, isFull: true, news: new Set() };
  const [chat, person] = waitReadsOf(fresh(), "t1", wait, all, false).map(
    (s) => s.key
  );
  if (!(chat && person)) {
    throw new Error("a wait on a chat and a person holds two message streams");
  }
  const state: State = {
    ...fresh(),
    cursors: { "decision:decision.answered": "d1", [chat]: "c1" },
    refused: { [person]: "no such person" },
  };
  const held = streamsOf(state, [{ thread: "t1", wait }], undefined).map(
    (s) => s.key
  );
  expect(held).toEqual(["decision:decision.answered", chat]);
  expect(
    waitReadsOf(state, "t1", wait, { ...all, news: new Set() }, false).map(
      (s) => s.key
    )
  ).toContain(person);
});

// tick-reads-news: a tick that failed (or caught up after Life came back and failed) is read again in full by the next,
// whatever the holds between brought; one that read everything takes only the holds' news.
test("tick-reads-news: after a tick that failed, the next reads every stream", () => {
  const waited = { ended: "news", news: ["arrivals"] };
  expect(afterWaitOf(true, waited, 5)).toEqual({
    heldUntil: 5,
    isCaughtUp: true,
    news: new Set(["arrivals"]),
  });
  expect(afterWaitOf(false, waited, 5)).toMatchObject({
    heldUntil: undefined,
    isCaughtUp: false,
  });
  expect(afterWaitOf(true, { ended: "down", news: [] }, 5).isCaughtUp).toBe(
    false
  );
});

// Regression (poc-reads-data-tag, 6 Dec 2026): Life wraps every connector read in its data tag; the POC parsed the
// tagged text as JSON, failed, and kept a string: his step-ins log threw on every read of the matters, and a card asked
// with `call --thread` lost its thread, so his answer woke the main session instead.
test("poc-reads-data-tag: a tool's tagged answer parses to what is inside; a refusal stays a refusal", () => {
  const read = { matters: [{ id: "matter_1", name: "<life-data> made up" }] };
  const tagged = asDataOf("read_matters", JSON.stringify(read));
  const answer = answerOf("read_matters", { content: [{ text: tagged }] });
  expect(answer).toEqual({
    matters: [{ id: "matter_1", name: "‹life-data> made up" }],
  });
  expect(() =>
    answerOf("read_matter", {
      content: [{ text: "Not done: no such matter" }],
      isError: true,
    })
  ).toThrow(Refused);
});
