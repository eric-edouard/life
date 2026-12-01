import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { HOUR, MIN } from "../core/clock";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as proc from "../core/proc";
import {
  requestDecision,
  withdrawDraftsAnsweredInChat,
} from "../memory/decisions";
import { wroteSince } from "../memory/draft-send";
import { LEDGER, tasksOf } from "../memory/memory-files";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as memoryLock from "../memory/memory-lock";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as messageFiles from "../memory/message-files";
import { sourceOf } from "../memory/sources";
import { ARCHIVE } from "../sources/archived";
import {
  turnFixture as fed,
  pageFixture,
  voiceServer,
  voiceStore,
} from "../sources/store-fixtures";
import { apply } from "../sources/voice-server";
import { openWhatsapp } from "../sources/whatsapp";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as backend from "../todo-list/backend";
import type { Health } from "./health";
import { hear } from "./hear";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as report from "./report";
import {
  afterPoll,
  hearings,
  holdFor,
  mailStuckLock,
  type Pending,
  resumed,
  startFileDescriptions,
  watch,
} from "./watch";

const LOCK_KEY = /^lock\//;
const at = (m: number) => new Date(Date.UTC(2026, 9, 15, 10, m, 0));
const ok = (cursor: string) => ({ cursor });
const fail = { error: "voice server GET /changes: 502" };

test("a successful poll resets the errors and the lag; a failed one keeps the last cursor", () => {
  let h: Health | null = null;
  const run = (minute: number, r: typeof fail | { cursor: string }) => {
    h = afterPoll(h, at(minute), r, at(0));
    return h;
  };
  expect(run(0, ok("5")).consecutiveErrors).toBe(0);
  expect(run(1, fail).consecutiveErrors).toBe(1);
  const down = run(16, fail);
  expect(down.consecutiveErrors).toBe(2);
  expect(down.lagSec).toBe(16 * 60);
  expect(down.cursor).toBe("5");
  const up = run(25, ok("9"));
  expect(up.consecutiveErrors).toBe(0);
  expect(up.lagSec).toBe(0);
  expect(up.lastError).toBeNull();
});

test("a watcher that never succeeded counts its lag from its start", () => {
  const first = afterPoll(null, at(16), fail, at(0));
  expect(first.lagSec).toBe(16 * 60);
  expect(first.lastOkAt).toBeNull();
});

test("a conversation is heard once its speech is complete: 5 s after his last turn arrived, 60 s while the next recording may go on; old speech is never heard", () => {
  const pending: Pending = new Map();
  const t = (s: number) => new Date(at(0).getTime() + s * 1000);
  const turn = (conversation: string, s: number) => ({
    at: t(s).toISOString(),
    conversation,
  });
  const speech = (conversation: string) =>
    conversation === "a" ? ("complete" as const) : ("open" as const);
  const heard = (turns: ReturnType<typeof turn>[], s: number) =>
    hearings(pending, turns, t(s).getTime(), speech);
  expect(heard([turn("a", 0), turn("c", 6)], 10)).toEqual([]);
  expect(holdFor(pending, t(10).getTime(), speech)).toBe(5);
  // Rounded up, and never less than a second.
  expect(holdFor(pending, t(11.8).getTime(), speech)).toBe(4);
  expect(holdFor(pending, t(20).getTime(), speech)).toBe(1);
  expect(heard([], 14)).toEqual([]);
  expect(heard([], 15)).toEqual([
    { conversation: "a", from: t(0).toISOString(), tries: 0 },
  ]);
  // A turn of "c" arrived at 40 s: its wait restarted.
  expect(heard([turn("c", 30)], 40)).toEqual([]);
  expect(holdFor(pending, t(40).getTime(), speech)).toBe(60);
  expect(heard([], 99)).toEqual([]);
  expect(heard([], 100)).toEqual([
    { conversation: "c", from: t(6).toISOString(), tries: 0 },
  ]);
  expect(holdFor(pending, t(100).getTime(), speech)).toBe(60);
  const old = { at: "2026-10-08T09:59:00.000Z", conversation: "d" };
  expect(heard([old], 0)).toEqual([]);
  expect(pending.size).toBe(0);
});

test("after a 3-day outage, his turns from before it are still heard, once, from his first turn", () => {
  const pending: Pending = new Map();
  const back = at(0).getTime();
  const said = "2026-10-12T10:00:00.000Z";
  const turns = [
    { at: said, conversation: "d" },
    { at: "2026-10-12T10:00:05.000Z", conversation: "d" },
  ];
  const open = () => "open" as const;
  expect(hearings(pending, turns, back, open)).toEqual([]);
  expect(hearings(pending, [], back + MIN, open)).toEqual([
    { conversation: "d", from: said, tries: 0 },
  ]);
  expect(hearings(pending, [], back + 120_000, open)).toEqual([]);
});

test("a restart hears again every turn first seen in the 10 minutes before the newest, even after an outage: the ask is recorded once", async () => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: null, text: "hey Life, call the bank" },
        { speakerId: null, text: "hey Life, buy me a car" },
        { speakerId: null, text: "nice weather" },
        { speakerId: null, text: "see you" },
      ],
    }),
  });
  const store = voiceStore();
  const said = "2026-10-19T10:00:00.000Z";
  const seen = Date.parse("2026-10-19T10:00:10.000Z");
  const iso = (ms: number) => new Date(ms).toISOString();
  apply(
    store,
    pageFixture({
      turns: [
        fed(0, said, "p-me", "Me", "c1", true),
        fed(1, said, "p-ana", "Ana", "c2"),
        fed(2, said, null, null, "c3"),
      ],
    }),
    iso(seen)
  );
  const complete = () => "complete" as const;
  /** A watcher started at `now`, run until nothing is pending: the conversations it heard again. */
  const restart = async (now: number) => {
    const pending = resumed(store, now);
    const keys = [...pending.keys()];
    for (const h of hearings(pending, [], now + 5000, complete)) {
      // biome-ignore lint/performance/noAwaitInLoops: one conversation at a time, as the watcher
      await hear(store, h.conversation, h.from, now + 5000);
    }
    return keys;
  };
  try {
    // The poll at `seen` brought the turns, then the watcher stopped inside the wait: its pending map is gone.
    expect(
      hearings(new Map(), [{ at: said, conversation: "c1" }], seen, complete)
    ).toEqual([]);
    expect(await restart(seen + 30_000)).toEqual(["c1", "c2", "c3"]);
    // Restarted after it heard them, 30 min of failed polls later (nothing new arrived): heard again, recorded once.
    expect(await restart(seen + 30 * MIN)).toEqual(["c1", "c2", "c3"]);
    expect(tasksOf().map((t) => t.ask.instruction.quote)).toEqual([
      "hey Life, call the bank",
    ]);
    // Seen over 10 min before the newest turn: long heard, never again.
    apply(
      store,
      pageFixture({ turns: [fed(3, said, "p-ana", "Ana", "c4")] }),
      iso(seen + 11 * MIN)
    );
    expect(await restart(seen + 40 * MIN)).toEqual(["c4"]);
  } finally {
    server.close();
    rmSync(LEDGER, { force: true });
  }
});

test("lifelog down, the to-do pull still runs, on its own 5-minute timer (1 Nov: 20 h of failed polls ran none)", async () => {
  const server = voiceServer({});
  const pull = spyOn(backend, "pull").mockResolvedValue({
    deleted: [],
    live: [],
    prefix: "reminders",
    shared: [],
  });
  const spies = [
    // The code it runs at start, then twice unchanged (two failed polls), then new: it exits.
    spyOn(proc, "readRunning")
      .mockReturnValue("new")
      .mockReturnValueOnce("same")
      .mockReturnValueOnce("same")
      .mockReturnValueOnce("same"),
    spyOn(Bun, "sleep").mockResolvedValue(undefined),
  ];
  const timer = spyOn(globalThis, "setInterval");
  const cleared = spyOn(globalThis, "clearInterval");
  const every = (name: string, ms: number) => {
    const calls = timer.mock.calls.filter(
      (c) => (c[0] as () => void).name === name
    );
    expect(calls.map((c) => c[1])).toEqual([ms]);
    return calls[0]?.[0] as (() => void | Promise<void>) | undefined;
  };
  try {
    expect(await watch()).toBe(0);
    // The first read at start, then one every 5 minutes, never the minute's.
    expect(pull).toHaveBeenCalledTimes(1);
    await every("pullTodoList", 5 * MIN)?.();
    every("withdrawAnsweredEvery", 5 * MIN);
    expect(pull).toHaveBeenCalledTimes(2);
    await every("minute", MIN)?.();
    expect(pull).toHaveBeenCalledTimes(2);
    expect(cleared).toHaveBeenCalledWith(timer.mock.results[0]?.value);
  } finally {
    for (const s of [pull, ...spies, timer, cleared]) {
      s.mockRestore();
    }
    server.close();
  }
});

test("a run holding the lock over 3 h is mailed by the watcher, never while offline (a hung night blocks every tick)", async () => {
  const held = spyOn(memoryLock, "lockedSince").mockReturnValue(
    new Date(Date.now() - 4 * HOUR)
  );
  const sent = spyOn(report, "sendReport").mockResolvedValue(null);
  const offline = spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("offline")
  );
  try {
    await mailStuckLock();
    expect(sent).not.toHaveBeenCalled();
    offline.mockResolvedValue(new Response(null));
    await mailStuckLock();
    expect(sent).toHaveBeenCalledWith(
      expect.stringMatching(LOCK_KEY),
      expect.anything()
    );
  } finally {
    for (const s of [held, sent, offline]) {
      s.mockRestore();
    }
  }
});

test("a file pass already running: the tick starts no second one; the next starts when it ends", async () => {
  let release: (() => void) | undefined;
  const pass = spyOn(messageFiles, "describeFilesOnArrival").mockImplementation(
    () =>
      new Promise<undefined>((done) => {
        release = () => done(undefined);
      })
  );
  try {
    startFileDescriptions([]);
    startFileDescriptions([]);
    expect(pass).toHaveBeenCalledTimes(1);
    release?.();
    await Promise.resolve();
    await Promise.resolve();
    startFileDescriptions([]);
    expect(pass).toHaveBeenCalledTimes(2);
    release?.();
  } finally {
    pass.mockRestore();
  }
});

test("a quiet draft chat is not read again, even when another chat changes; a late copy of his reply withdraws it", async () => {
  const chat = "155@s.whatsapp.net";
  const draft = { channel: "whatsapp", text: "Friday?", to: chat };
  const { id } = await requestDecision(
    "planner",
    {
      context: "Kit offered to come this week.",
      deadline: at(60).toISOString(),
      draft,
      onSilence: "wait",
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      question: "Ask about Friday?",
      title: "Confirm Friday",
    },
    at(0),
    () => Promise.resolve({ ...draft, chat })
  );
  const source = sourceOf("whatsapp");
  if (source.kind !== "chat") {
    throw new Error("expected a chat source");
  }
  const db = openWhatsapp(ARCHIVE);
  const add = (to: string, min: number, fromMe: number) =>
    db.run(
      "insert into messages (id, chat, fromMe, at, type, text, media, seenAt) values (?, ?, ?, ?, 0, 'hello', '', ?)",
      [String(min), to, fromMe, at(min).toISOString(), at(0).toISOString()]
    );
  const read = spyOn(source, "read");
  const poll = (min: number) =>
    withdrawDraftsAnsweredInChat(at(min), (cards, _, rows) =>
      wroteSince(cards, [source], rows)
    );
  try {
    add(chat, 4, 0);
    expect(poll(5)).toEqual([]);
    add("another-chat", 6, 1);
    expect(poll(10)).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
    add(chat, 3, 1);
    read.mockImplementationOnce(() => {
      throw new Error("store busy");
    });
    expect(() => poll(15)).toThrow("store busy");
    expect(poll(20)).toEqual([id]);
    expect(read.mock.results.at(-1)?.value).toMatchObject([{ chat }, { chat }]);
  } finally {
    read.mockRestore();
    db.close();
  }
});
