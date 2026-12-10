import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { basename, dirname } from "node:path";
import { HOUR, MIN } from "../core/clock";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as fileTrigger from "../core/file-trigger";
import { setSettings, settings } from "../core/settings";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as answeredHimself from "../memory/answered-himself";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as gatherModule from "../memory/gather";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as searchIndex from "../memory/index-writer";
import { LEDGER, tasksOf } from "../memory/memory-files";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as memoryLock from "../memory/memory-lock";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as messageFiles from "../memory/message-files";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as sources from "../memory/sources";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as unitWriter from "../memory/unit-writer";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as vectors from "../memory/vectors";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as who from "../memory/who";
import { MESSAGES_ARRIVED } from "../sources/archived";
import { apply } from "../sources/voice-server/voice-server-feed";
import {
  turnFixture as fed,
  pageFixture,
  voiceServer,
  voiceStore,
} from "../test-data/store-fixtures";
import { hear } from "./hear";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as report from "./report";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as runningCode from "./running-code";
import {
  afterPoll,
  hearings,
  holdFor,
  type Pending,
  publishToday,
  resumed,
  startFileDescriptions,
  watch,
  watchMessagesArrived,
} from "./watch";
import { mailStuckLock, syncMeasurements } from "./watch-jobs";
import type { WatcherHealth } from "./watcher-health";

const LOCK_KEY = /^lock\//;
const at = (m: number) => new Date(Date.UTC(2026, 9, 15, 10, m, 0));
const ok = (cursor: string) => ({ cursor });
const fail = { error: "voice server GET /changes: 502" };

test("a successful poll resets the errors and the lag; a failed one keeps the last cursor", () => {
  let h: WatcherHealth | null = null;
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

test("lifelog down, the to-do minute still runs (1 Nov: 20 h of failed polls ran none)", async () => {
  const server = voiceServer({});
  const spies = [
    // The code it runs at start, then twice unchanged (two failed polls), then new: it exits.
    spyOn(runningCode, "readRunning")
      .mockReturnValue("new")
      .mockReturnValueOnce("same")
      .mockReturnValueOnce("same")
      .mockReturnValueOnce("same"),
    spyOn(Bun, "sleep").mockResolvedValue(undefined),
  ];
  const timer = spyOn(globalThis, "setInterval");
  const cleared = spyOn(globalThis, "clearInterval");
  // The file triggers it starts, and those it stops on its way out.
  const started: string[] = [];
  const stopped: string[] = [];
  const triggers = spyOn(fileTrigger, "onFileChange").mockImplementation(
    (t) => {
      started.push(t.job);
      return () => {
        stopped.push(t.job);
      };
    }
  );
  try {
    expect(await watch()).toBe(0);
    // Every minute on its own, until new code stops the watcher.
    expect(timer).toHaveBeenCalledWith(expect.any(Function), MIN);
    expect(cleared).toHaveBeenCalledWith(timer.mock.results[0]?.value);
    // messages-arrived-stamp: a message archived starts withdrawal and today's units, stopped with the watcher.
    expect(started).toEqual(
      expect.arrayContaining(["watch.withdraw", "watch.today"])
    );
    expect(stopped).toEqual(expect.arrayContaining(started));
  } finally {
    for (const s of [...spies, timer, cleared, triggers]) {
      s.mockRestore();
    }
    server.close();
  }
});

test("a run holding the lock over 3 h is mailed by the watcher, never while offline (a hung night blocks every tick)", async () => {
  const held = spyOn(memoryLock, "processingSince").mockReturnValue(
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

test("syncMeasurements auto-enables apple-health once on first upload, survives a transient sync failure, respects opt-out, and stays quiet when voice server is down", async () => {
  const before = settings().sources;
  try {
    setSettings({ sources: before.filter((s) => s !== "apple-health") });
    // Unreachable voice server while apple-health is off: quiet no-op, no settings write.
    let synced = 0;
    await syncMeasurements({
      hasCopy: () => false,
      hasUploaded: () => Promise.reject(new Error("ConnectionRefused")),
      isEnabled: () => false,
      sync: () => {
        synced += 1;
        return Promise.resolve();
      },
      voiceMissing: () => false,
    });
    expect(synced).toBe(0);
    expect(settings().sources).not.toContain("apple-health");

    // First upload detected, but initial sync transiently fails: apple-health is still enabled so next minute recovers.
    await expect(
      syncMeasurements({
        hasCopy: () => false,
        hasUploaded: () => Promise.resolve(true),
        isEnabled: () => false,
        sync: () => Promise.reject(new Error("503")),
        voiceMissing: () => false,
      })
    ).rejects.toThrow("503");
    expect(settings().sources).toContain("apple-health");

    // Later user opt-out once a local copy exists: never re-enabled.
    setSettings({ sources: before.filter((s) => s !== "apple-health") });
    await syncMeasurements({
      hasCopy: () => true,
      hasUploaded: () => Promise.resolve(true),
      isEnabled: () => false,
      sync: () => {
        synced += 1;
        return Promise.resolve();
      },
      voiceMissing: () => false,
    });
    expect(synced).toBe(0);
    expect(settings().sources).not.toContain("apple-health");
  } finally {
    setSettings({ sources: before });
  }
});

test("voice-off-staleness-reindex: publishToday reindexes whole when voice is off and memory/truth is stale", async () => {
  const listenSpy = spyOn(sources, "listening").mockReturnValue(false);
  const staleSpy = spyOn(searchIndex, "readStaleness").mockReturnValue("index");
  const reindexSpy = spyOn(searchIndex, "reindex").mockResolvedValue(undefined);
  try {
    // First publish clears the startup `isIndexOwed = true`; the second proves `!listening()` checks `readStaleness()`.
    await publishToday();
    reindexSpy.mockClear();
    staleSpy.mockClear();
    await publishToday();
    expect(staleSpy).toHaveBeenCalled();
    expect(reindexSpy).toHaveBeenCalled();
  } finally {
    listenSpy.mockRestore();
    staleSpy.mockRestore();
    reindexSpy.mockRestore();
  }
});

// Regression (embed-after-reindex, 6 Dec 2026): a message found by its words in minutes waited up to 10 more for search
// by meaning (the embed ran on its own timer only). A reindex that wrote units embeds them at once.
test("embed-after-reindex: a reindex that wrote units embeds them once the lock is let go; one that wrote none doesn't", async () => {
  /** Every promise step already queued has run (a macrotask comes after them all): what follows "nothing more" is proven. */
  const drained = () => new Promise<void>((done) => setImmediate(done));
  const gathered = spyOn(gatherModule, "gather").mockResolvedValue({} as never);
  const people = spyOn(who, "readPeople").mockResolvedValue({} as never);
  const silent = spyOn(sources, "listening").mockReturnValue(false);
  const published = spyOn(unitWriter, "publishTodayUnits").mockResolvedValue({
    hasGoneOrBack: false,
    written: [],
  } as never);
  // Each reindex behind its own gate: an embed before its index is written fails the test.
  const wholeIndexing = Promise.withResolvers<void>();
  const unitsIndexing = Promise.withResolvers<void>();
  const indexed = spyOn(searchIndex, "reindexUnits").mockImplementation(
    () => unitsIndexing.promise as never
  );
  const whole = spyOn(searchIndex, "reindex").mockImplementation(
    () => wholeIndexing.promise as never
  );
  // Stale once: the next publish reindexes whole; then only what a sync wrote (`readStaleness`).
  const stale = spyOn(searchIndex, "readStaleness")
    .mockReturnValueOnce("index")
    .mockReturnValue(null);
  const embedder = spyOn(vectors, "embedderNow").mockReturnValue({} as never);
  const lockedAtEmbed: boolean[] = [];
  /** Each embed run's end, released by the test (`release`): one rejects, as an embedder that fails. */
  const holds: { done: () => void; fail: () => void }[] = [];
  // Which texts each embed run reads: every one after a whole reindex, only the units written after a units-only one.
  const searched = spyOn(searchIndex, "readSearchedTexts").mockReturnValue(
    false
  );
  const embedded = spyOn(vectors, "embedNew").mockImplementation(
    (_, readTexts) => {
      readTexts({} as never);
      lockedAtEmbed.push(memoryLock.isLocked());
      const run = Promise.withResolvers<void>();
      holds.push({
        done: () => run.resolve(),
        fail: () => run.reject(new Error("embedder down")),
      });
      return run.promise as never;
    }
  );
  const release = async (i: number, how: "done" | "fail" = "done") => {
    holds[i]?.[how]();
    await drained();
  };
  try {
    // Whole: embeds only once the index is written, never under the lock.
    const wholePublish = publishToday();
    await drained();
    expect(whole).toHaveBeenCalledTimes(1);
    expect(embedded).not.toHaveBeenCalled();
    wholeIndexing.resolve();
    await wholePublish;
    expect(embedded).toHaveBeenCalledTimes(1);
    await release(0);
    // Nothing written: no embed.
    await publishToday();
    await drained();
    expect(embedded).toHaveBeenCalledTimes(1);
    // Units written: embedded.
    published.mockResolvedValue({
      hasGoneOrBack: false,
      written: [{ id: "unit_made_up" }],
    } as never);
    const unitsPublish = publishToday();
    await drained();
    expect(indexed).toHaveBeenCalledTimes(1);
    expect(embedded).toHaveBeenCalledTimes(1);
    unitsIndexing.resolve();
    await unitsPublish;
    expect(embedded).toHaveBeenCalledTimes(2);
    // Reindexes during that running embed: no second at once, one more after it (after a failed one too), not one each.
    await publishToday();
    await publishToday();
    expect(embedded).toHaveBeenCalledTimes(2);
    await release(1, "fail");
    expect(embedded).toHaveBeenCalledTimes(3);
    await release(2);
    expect(embedded).toHaveBeenCalledTimes(3);
    expect(lockedAtEmbed).toEqual([false, false, false]);
    // Whole reindex: every text; units only: the unit written; the owed run after it: every text.
    expect(searched.mock.calls.map(([, units]) => units)).toEqual([
      undefined,
      ["unit_made_up"],
      undefined,
    ]);
  } finally {
    wholeIndexing.resolve();
    unitsIndexing.resolve();
    for (const h of holds) {
      h.done();
    }
    for (const s of [
      gathered,
      people,
      silent,
      published,
      indexed,
      whole,
      stale,
      embedder,
      searched,
      embedded,
    ]) {
      s.mockRestore();
    }
  }
});

// Regression (messages-arrived-stamp, 6 Dec 2026): a draft he answered in the chat itself waited up to 30 s to be
// withdrawn, and today's units up to 5 min, though the archive knew at once that a message arrived.
test("messages-arrived-stamp: a message archived starts draft withdrawal and today's units, their old timers the fallback", async () => {
  const registered: Parameters<typeof fileTrigger.onFileChange>[0][] = [];
  const trigger = spyOn(fileTrigger, "onFileChange").mockImplementation((t) => {
    registered.push(t);
    return () => undefined;
  });
  const withdrawn = spyOn(
    answeredHimself,
    "withdrawDraftsAnsweredInChat"
  ).mockReturnValue([]);
  const gathered = spyOn(gatherModule, "gather").mockRejectedValue(
    new Error("today's gather reached")
  );
  try {
    watchMessagesArrived();
    expect(
      registered.map((t) => [
        t.job,
        t.debounceMs,
        t.fallbackMs,
        t.dir,
        t.named(basename(MESSAGES_ARRIVED)),
      ])
    ).toEqual([
      ["watch.withdraw", 1000, 30_000, dirname(MESSAGES_ARRIVED), true],
      ["watch.today", 5000, 5 * MIN, dirname(MESSAGES_ARRIVED), true],
    ]);
    await registered[0]?.run(false);
    expect(withdrawn).toHaveBeenCalledTimes(1);
    await expect(Promise.resolve(registered[1]?.run(false))).rejects.toThrow(
      "today's gather reached"
    );
  } finally {
    trigger.mockRestore();
    withdrawn.mockRestore();
    gathered.mockRestore();
  }
});
