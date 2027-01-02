import { describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { HOUR, MIN, SECOND } from "../../core/clock";
import * as fileTrigger from "../../core/file-trigger";
import * as outputs from "../../core/outputs";
import { LIFE_STATE_DIR } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { readTasks } from "../../memory/ledger/read-ledger";
import * as answeredHimself from "../../memory/needs-owner/answered-himself";
import * as who from "../../memory/people/read-people";
import * as searchIndex from "../../memory/search/index-writer";
import * as vectors from "../../memory/search/vectors";
import * as memoryLock from "../../memory/store/memory-lock";
import { LEDGER } from "../../memory/store/memory-paths";
import * as gatherModule from "../../memory/units/gather";
import * as messageFiles from "../../memory/units/message-files";
import * as sources from "../../memory/units/sources";
import * as unitWriter from "../../memory/units/unit-writer";
import { MESSAGES_ARRIVED } from "../../sources/archive/archived";
import {
  conversation as conversationFixture,
  turnFixture as fed,
  pageFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import * as todoList from "../../todo-list/backend";
import { apply, markPressHandled } from "../../voice-server/voice-server-feed";
import { readJobStatuses } from "../health/job-status";
import type { WatcherHealth } from "../health/watcher-health";
import { readWatcherHealth, WATCHER_HEALTH } from "../health/watcher-health";
import * as runningCode from "../processes/running-code";
import type { Pending } from "./spoken-ask/hearing-queue";
import {
  hearings,
  holdFor,
  readHearingOutage,
  resumed,
} from "./spoken-ask/hearing-queue";
import {
  hearPress,
  recordTranscriptUnavailablePress,
} from "./spoken-ask/press/hear-press";
import { hear } from "./spoken-ask/wake/hear-wake-words";
import * as todoListChanges from "./todo-list-changes";
import { startTodoListRead } from "./todo-list-read";
import {
  afterPoll,
  beatQuiet,
  drainPendingPresses,
  hearPage,
  watch,
} from "./watch";
import { fileDescriptions, watchMessagesArrived } from "./watch-arrivals";
import { publishToday } from "./watch-index";
import { syncMeasurements } from "./watch-jobs";

const at = (m: number) => new Date(Date.UTC(2026, 9, 15, 10, m, 0));
const ok = (cursor: string) => ({ cursor });
const fail = { error: "voice server GET /changes: 502" };

test("a successful poll resets the errors and the lag; a failed one keeps the last cursor", (): void => {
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

test("quiet-watcher-beats: with no voice to poll, its record still says it runs, and keeps the voice server's cursor", async () => {
  // Regression (#4994): a stopped watcher was never noticed without a voice source.
  const was = readWatcherHealth();
  try {
    await Bun.write(
      WATCHER_HEALTH,
      JSON.stringify(afterPoll(null, at(0), ok("7"), at(0)))
    );
    setSystemTime(at(16));
    beatQuiet();
    expect(readWatcherHealth()).toMatchObject({
      cursor: "7",
      lastPollAt: at(16).toISOString(),
    });
  } finally {
    setSystemTime();
    if (was) {
      await Bun.write(WATCHER_HEALTH, JSON.stringify(was));
    } else {
      rmSync(WATCHER_HEALTH, { force: true });
    }
  }
});

test("a watcher that never succeeded counts its lag from its start", (): void => {
  const first = afterPoll(null, at(16), fail, at(0));
  expect(first.lagSec).toBe(16 * 60);
  expect(first.lastOkAt).toBeNull();
});

test("a conversation is heard once its speech is complete: 5 s after his last turn arrived, 60 s while the next recording may go on; old speech is never heard", (): void => {
  const pending: Pending = new Map();
  const t = (s: number) => new Date(at(0).getTime() + s * SECOND);
  const turn = (conversation: string, s: number) => ({
    at: t(s).toISOString(),
    conversation,
  });
  const speech = (conversation: string) =>
    conversation === "a" ? ("complete" as const) : ("open" as const);
  const heard = (turns: ReturnType<typeof turn>[], s: number) =>
    hearings(pending, turns, t(s).getTime(), speech);
  expect(heard([turn("a", 0), turn("c", 6)], 10)).toStrictEqual([]);
  expect(holdFor(pending, t(10).getTime(), speech)).toBe(5);
  // Rounded up, and never less than a second.
  expect(holdFor(pending, t(11.8).getTime(), speech)).toBe(4);
  expect(holdFor(pending, t(20).getTime(), speech)).toBe(1);
  expect(heard([], 14)).toStrictEqual([]);
  expect(heard([], 15)).toStrictEqual([
    { conversation: "a", from: t(0).toISOString(), tries: 0 },
  ]);
  // A turn of "c" arrived at 40 s: its wait restarted.
  expect(heard([turn("c", 30)], 40)).toStrictEqual([]);
  expect(holdFor(pending, t(40).getTime(), speech)).toBe(60);
  expect(heard([], 99)).toStrictEqual([]);
  expect(heard([], 100)).toStrictEqual([
    { conversation: "c", from: t(6).toISOString(), tries: 0 },
  ]);
  expect(holdFor(pending, t(100).getTime(), speech)).toBe(60);
  const old = { at: "2026-10-08T09:59:00.000Z", conversation: "d" };
  expect(heard([old], 0)).toStrictEqual([]);
  expect(pending.size).toBe(0);
});

test("the watcher recovers one wake after six failed fetches and a restart beyond the replay window", async () => {
  const store = voiceStore();
  const start = Date.parse("2026-10-10T00:00:00.000Z");
  const from = new Date(start).toISOString();
  let attempts = 0;
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => {
      attempts += 1;
      return attempts <= 6
        ? null
        : { turns: [{ speakerId: null, text: "Hey Life, check the plants" }] };
    },
  });
  const pending: Pending = new Map();
  const pollOnce = (
    queue: Pending,
    owner: { at: string; conversation: string }[] = []
  ) => hearPage(store, queue, new Map(), { owner, presses: [] }, null);
  try {
    setSystemTime(start);
    apply(
      store,
      pageFixture({ turns: [fed(0, from, "p-me", "Me", "c1", true)] }),
      from
    );
    await pollOnce(pending, [{ at: from, conversation: "c1" }]);
    // A newer page moves c1 outside the restart replay window before its first fetch.
    apply(
      store,
      pageFixture({ turns: [fed(1, from, "p-other", "Other", "c2")] }),
      new Date(start + HOUR).toISOString()
    );
    expect(resumed(store, start + HOUR).has("c1")).toBe(true);
    for (let i = 1; i <= 6; i += 1) {
      setSystemTime(start + i * HOUR);
      await pollOnce(pending);
      expect(attempts).toBe(i);
      expect(readTasks()).toHaveLength(0);
    }
    const now = start + 10 * 24 * HOUR;
    setSystemTime(now);
    const restarted = resumed(store, now);
    expect(restarted.get("c1")?.tries).toBe(6);
    expect(readHearingOutage(store)).toBe(start + HOUR);
    expect(await pollOnce(restarted)).toEqual(new Date(from));
    expect(attempts).toBe(7);
    expect(readHearingOutage(store)).toBe(Number.POSITIVE_INFINITY);
    expect(readTasks().map((t) => t.ask.instruction.quote)).toEqual([
      "Hey Life, check the plants",
    ]);
    expect(resumed(store, now).has("c1")).toBe(false);
  } finally {
    setSystemTime();
    server.close();
    store.close();
    rmSync(LEDGER, { force: true });
  }
});

test("each poll's hearing ends a marked wake whose words failed as one wordless `wake:<job>` ask, once", async () => {
  const store = voiceStore();
  const start = Date.parse("2026-10-10T00:00:00.000Z");
  const at = (s: number) => new Date(start + s * SECOND).toISOString();
  try {
    setSystemTime(start + 5 * MIN);
    apply(
      store,
      pageFixture({
        jobs: [
          {
            captureEnd: at(20),
            captureStart: at(0),
            endedOnSilence: true,
            id: "job-failed-wake",
            state: "failed",
            wakeRange: { end: at(11), start: at(10) },
          },
        ],
      }),
      at(30)
    );
    await hearPage(
      store,
      new Map(),
      new Map(),
      { owner: [], presses: [] },
      null
    );
    await hearPage(
      store,
      new Map(),
      new Map(),
      { owner: [], presses: [] },
      null
    );
    const asks = readTasks().map((t) => t.ask);
    expect(asks).toHaveLength(1);
    expect(asks[0]?.instruction).toMatchObject({
      quote: "",
      ref: "wake:job-failed-wake",
    });
    expect(asks[0]?.after.markedWakeEnd).toBe("wordsFailed");
  } finally {
    setSystemTime();
    store.close();
    rmSync(LEDGER, { force: true });
  }
});

for (const [name, lateBy, isNewSpeech, expected, isRestarted = false] of [
  ["credited to him days later is no new ask", 6 * 24 * HOUR, false, 1],
  ["credited to him minutes later still is one", 5 * MIN, false, 2],
  ["that only arrives days later still is one", 6 * 24 * HOUR, true, 2],
  [
    "credited to him just after a restart is no new ask",
    6 * 24 * HOUR,
    false,
    1,
    true,
  ],
  ["that arrived before an outage still is one", 12 * SECOND, true, 2, true],
] as const) {
  test(`speech right after his wake ${name}`, async (): Promise<void> => {
    const store = voiceStore();
    const start = Date.parse("2026-10-10T00:00:00.000Z");
    const at = (s: number) => new Date(start + s * SECOND).toISOString();
    const wake = {
      ...fed(0, at(0), "p-me", "Me", "c1", true),
      endAt: at(4),
      jobId: "job-1",
    };
    const speechAfter = (isHis: boolean) => ({
      ...(isHis
        ? fed(0, at(6), "p-me", "Me", "c1", true)
        : fed(0, at(6), "p-other", "Other", "c1", false)),
      endAt: at(9),
      jobId: "job-2",
    });
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({
        turns: [{ speakerId: "p-me", text: "Hey Life, check the plants" }],
      }),
      "/transcription-jobs/job-2/transcript": () => ({
        turns: [{ speakerId: "p-me", text: "and water the ferns" }],
      }),
      "/transcription-jobs/job-3/transcript": () => ({
        turns: [{ speakerId: "p-ana", text: "see you" }],
      }),
    });
    let pending: Pending = new Map();
    const settle = async (
      from: number,
      owner: { at: string; conversation: string; ref?: string }[]
    ) => {
      setSystemTime(from);
      await hearPage(store, pending, new Map(), { owner, presses: [] }, null);
      setSystemTime(from + 2 * MIN);
      await hearPage(
        store,
        pending,
        new Map(),
        { owner: [], presses: [] },
        null
      );
    };
    try {
      apply(
        store,
        pageFixture({
          turns: isNewSpeech ? [wake] : [wake, speechAfter(false)],
        }),
        at(12)
      );
      await settle(start + 12 * SECOND, [
        { at: wake.startAt, conversation: "c1", ref: "wake" },
      ]);
      expect(readTasks()).toHaveLength(1);
      const later = start + 12 * SECOND + lateBy;
      const iso = new Date(later).toISOString();
      if (isRestarted && !isNewSpeech) {
        // Someone else's fresh words make the restart hear this conversation again.
        const other = {
          ...fed(0, at(20), "p-ana", "Ana", "c1"),
          endAt: at(24),
          jobId: "job-3",
        };
        apply(store, pageFixture({ turns: [other] }), iso);
        pending = resumed(store, later);
      }
      apply(store, pageFixture({ turns: [speechAfter(true)] }), iso);
      if (isRestarted && isNewSpeech) {
        // The words arrived, then Life was off for three days: only the restart hears them.
        pending = resumed(store, later + 3 * 24 * HOUR);
        await settle(later + 3 * 24 * HOUR, []);
      } else {
        await settle(later, [{ at: at(6), conversation: "c1", ref: "next" }]);
      }
      expect(readTasks()).toHaveLength(expected);
      expect(pending.size).toBe(0);
    } finally {
      setSystemTime();
      server.close();
      store.close();
      rmSync(LEDGER, { force: true });
    }
  });
}

test("after a 3-day outage, his turns from before it are still heard, once, from his first turn", (): void => {
  const pending: Pending = new Map();
  const back = at(0).getTime();
  const said = "2026-10-12T10:00:00.000Z";
  const turns = [
    { at: said, conversation: "d" },
    { at: "2026-10-12T10:00:05.000Z", conversation: "d" },
  ];
  const open = () => "open" as const;
  expect(hearings(pending, turns, back, open)).toStrictEqual([]);
  expect(hearings(pending, [], back + MIN, open)).toStrictEqual([
    { conversation: "d", from: said, tries: 0 },
  ]);
  expect(hearings(pending, [], back + 120_000, open)).toStrictEqual([]);
});

test("a restart hears again every turn first seen in the 10 minutes before the newest, even after an outage: the ask is recorded once", async (): Promise<void> => {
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
      await hear(store, h.conversation, h.from, now + 5000);
    }
    return keys;
  };
  try {
    // The poll at `seen` brought the turns, then the watcher stopped inside the wait: its pending map is gone.
    expect(
      hearings(new Map(), [{ at: said, conversation: "c1" }], seen, complete)
    ).toStrictEqual([]);
    expect(await restart(seen + 30_000)).toStrictEqual(["c1", "c2", "c3"]);
    // Restarted after it heard them, 30 min of failed polls later (nothing new arrived): heard again, recorded once.
    expect(await restart(seen + 30 * MIN)).toStrictEqual(["c1", "c2", "c3"]);
    expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
      "hey Life, call the bank",
    ]);
    // Seen over 10 min before the newest turn: long heard, never again.
    apply(
      store,
      pageFixture({ turns: [fed(3, said, "p-ana", "Ana", "c4")] }),
      iso(seen + 11 * MIN)
    );
    expect(await restart(seen + 40 * MIN)).toStrictEqual(["c4"]);
  } finally {
    server.close();
    rmSync(LEDGER, { force: true });
  }
});

test("lifelog down, the to-do minute still runs (1 Nov: 20 h of failed polls ran none)", async (): Promise<void> => {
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
    expect(await watch()).toStrictEqual({ state: "restarting" });
    // Every minute on its own, until new code stops the watcher.
    expect(timer).toHaveBeenCalledWith(expect.any(Function), MIN);
    expect(cleared).toHaveBeenCalledWith(timer.mock.results[0]?.value);
    // messages-arrived-stamp: a message archived starts withdrawal and today's units, stopped with the watcher.
    for (const expected of ["watch.withdraw", "watch.today"]) {
      expect(started).toContain(expected);
    }
    for (const expected of started) {
      expect(stopped).toContain(expected);
    }
  } finally {
    for (const s of [...spies, timer, cleared, triggers]) {
      s.mockRestore();
    }
    server.close();
  }
});

test("a file pass already running: the tick starts no second one; the next starts when it ends", async (): Promise<void> => {
  let release: (() => void) | undefined;
  const pass = spyOn(messageFiles, "describeFilesOnArrival").mockImplementation(
    () =>
      new Promise<undefined>((done) => {
        release = () => done(undefined);
      })
  );
  try {
    const first = fileDescriptions.run([]);
    await fileDescriptions.run([]);
    expect(pass).toHaveBeenCalledTimes(1);
    release?.();
    await first;
    const second = fileDescriptions.run([]);
    expect(pass).toHaveBeenCalledTimes(2);
    release?.();
    await second;
  } finally {
    pass.mockRestore();
  }
});

test("syncMeasurements auto-enables apple-health once on first upload, survives a transient sync failure, respects opt-out, and stays quiet when voice server is down", async (): Promise<void> => {
  const before = settings().sources;
  try {
    setSettings({
      sources: before.filter((s) => s !== "apple-health"),
    });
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
    setSettings({
      sources: before.filter((s) => s !== "apple-health"),
    });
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

// Regression (embed-after-reindex, 6 Dec 2026): a message found by its words in minutes waited up to 10 more for search
// by meaning (the embed ran on its own timer only). A reindex that wrote units embeds them at once.
test("embed-after-reindex: a reindex that wrote units embeds them once the lock is let go; one that wrote none doesn't", async (): Promise<void> => {
  /** Every promise step already queued has run (a macrotask comes after them all): what follows "nothing more" is proven. */
  const drained = () =>
    new Promise<void>((done) => {
      setImmediate(done);
    });
  const { Database } = await import("bun:sqlite");
  const { loadTruth } = await import("../../memory/identity/read-truth");
  const { unit } = await import("../../test-data/record-fixtures");
  const truth = await loadTruth();
  const realPeople = await who.readPeople();
  const gathered = spyOn(gatherModule, "gather").mockResolvedValue({
    at: new Date("2026-12-06T10:00:00.000Z"),
    built: [],
    conversations: [],
    engine: undefined,
    events: [],
    failed: [],
    fileEvents: [],
    fileLines: new Map(),
    files: {
      calls: 0,
      copied: 0,
      described: 0,
      failed: 0,
      failedRefs: [],
      missing: [],
      model: "test",
      ms: 0,
      read: 0,
      run: "r1",
      waiting: 0,
    },
    read: {},
    skipped: [],
    truth,
    window: { from: "2026-12-06", to: "2026-12-06" },
  });
  const people = spyOn(who, "readPeople").mockResolvedValue(realPeople);
  const silent = spyOn(sources, "listening").mockReturnValue(false);
  const published = spyOn(unitWriter, "publishTodayUnits").mockResolvedValue({
    added: 0,
    changed: 0,
    dates: [],
    hasGoneOrBack: false,
    removed: 0,
    written: [],
  });
  // Each reindex behind its own gate: an embed before its index is written fails the test.
  const wholeIndexing = Promise.withResolvers<boolean>();
  const unitsIndexing = Promise.withResolvers<boolean>();
  let callCount = 0;
  const whole = spyOn(searchIndex, "reindex").mockImplementation(() => {
    callCount += 1;
    if (callCount === 1) {
      return wholeIndexing.promise;
    }
    if (callCount === 2) {
      return Promise.resolve(false);
    }
    if (callCount === 3) {
      return unitsIndexing.promise;
    }
    return Promise.resolve(true);
  });
  const embedder = spyOn(vectors, "embedderNow").mockReturnValue({
    embed: () => Promise.resolve([]),
    model: "test-model",
  });
  const lockedAtEmbed: boolean[] = [];
  /** Each embed run's end, released by the test (`release`): one rejects, as an embedder that fails. */
  const holds: { done: () => void; fail: () => void }[] = [];
  // Which texts each embed run reads: every one after a whole reindex, only the units written after a units-only one.
  const searched = spyOn(searchIndex, "readSearchedTexts").mockReturnValue(
    false
  );
  const memDb = new Database(":memory:");
  const embedded = spyOn(vectors, "embedNew").mockImplementation(
    (_, readTexts) => {
      readTexts(memDb);
      lockedAtEmbed.push(memoryLock.isLocked());
      const run = Promise.withResolvers<number>();
      holds.push({
        done: () => run.resolve(0),
        fail: () => run.reject(new Error("embedder down")),
      });
      return run.promise;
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
    wholeIndexing.resolve(true);
    await wholePublish;
    expect(embedded).toHaveBeenCalledTimes(1);
    await release(0);
    // Nothing written and reindex returned false: no embed.
    await publishToday();
    await drained();
    expect(embedded).toHaveBeenCalledTimes(1);
    // Units written: embedded.
    published.mockResolvedValue({
      added: 1,
      changed: 0,
      dates: ["2026-12-06"],
      hasGoneOrBack: false,
      removed: 0,
      written: [unit({ id: "unit_made_up" })],
    });
    const unitsPublish = publishToday();
    await drained();
    expect(whole).toHaveBeenCalledTimes(3);
    expect(embedded).toHaveBeenCalledTimes(1);
    unitsIndexing.resolve(true);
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
    expect(lockedAtEmbed).toStrictEqual([false, false, false]);
    // Whole reindex: every text; units only: the unit written; the owed run after it: every text.
    expect(searched.mock.calls.map(([, units]) => units)).toStrictEqual([
      undefined,
      ["unit_made_up"],
      undefined,
    ]);
  } finally {
    wholeIndexing.resolve(false);
    unitsIndexing.resolve(false);
    for (const h of holds) {
      h.done();
    }
    for (const s of [
      gathered,
      people,
      silent,
      published,
      whole,
      embedder,
      searched,
      embedded,
    ]) {
      s.mockRestore();
    }
    memDb.close();
  }
});

const jobStatus = (name: string) =>
  readJobStatuses().find((job) => job.name === name);
const forgetJob = (name: string) =>
  rmSync(join(LIFE_STATE_DIR, "jobs", `${name}.json`), { force: true });

// Regression (messages-arrived-stamp, 6 Dec 2026): a draft he answered in the chat itself waited up to 30 s to be
// withdrawn, and today's units up to 5 min, though the archive knew at once that a message arrived.
test("messages-arrived-stamp: a message archived starts draft withdrawal and today's units, their old timers the fallback", async (): Promise<void> => {
  const registered: Parameters<typeof fileTrigger.onFileChange>[0][] = [];
  const trigger = spyOn(fileTrigger, "onFileChange").mockImplementation((t) => {
    registered.push(t);
    return () => undefined;
  });
  const withdrawn = spyOn(
    answeredHimself,
    "withdrawDraftsAnsweredInChat"
  ).mockResolvedValue([]);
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
    ).toStrictEqual([
      ["watch.withdraw", 1000, 30_000, dirname(MESSAGES_ARRIVED), true],
      ["watch.today", 5000, 5 * MIN, dirname(MESSAGES_ARRIVED), true],
    ]);
    await registered[0]?.run(false);
    expect(withdrawn).toHaveBeenCalledTimes(1);
    await registered[1]?.run(false);
    // file-jobs-in-health: how each ended is in the health read.
    expect(jobStatus("watch.withdraw")?.state).toBe("ok");
    expect(jobStatus("watch.today")?.lastError).toBe("today's gather reached");
  } finally {
    trigger.mockRestore();
    withdrawn.mockRestore();
    gathered.mockRestore();
    forgetJob("watch.withdraw");
    forgetJob("watch.today");
  }
});

test("file-jobs-in-health: a to-do list read that fails shows in the health read and comes back in a minute; one that lands inside its own write's lag comes back after it", async () => {
  const registered: Parameters<typeof fileTrigger.onFileChange>[0][] = [];
  const spies = [
    spyOn(fileTrigger, "onFileChange").mockImplementation((t) => {
      registered.push(t);
      return () => undefined;
    }),
    spyOn(outputs, "isOn").mockReturnValue(true),
    spyOn(todoList, "watchedTodoListFiles").mockReturnValue({
      dir: "/nowhere",
      named: () => true,
    }),
    spyOn(todoListChanges, "inbound").mockReturnValue([]),
    spyOn(todoListChanges, "lagLeftOf").mockReturnValue(4000),
  ];
  const pulled = spyOn(todoList, "pull").mockRejectedValueOnce(
    new Error("made-up list failure")
  );
  try {
    startTodoListRead();
    expect(await registered[0]?.run(false)).toEqual({ againInMs: MIN });
    expect(jobStatus("todo.pull")?.lastError).toBe("made-up list failure");
    expect(jobStatus("todo.pull")?.state).toBe("failed");
    pulled.mockResolvedValueOnce({
      deleted: [],
      live: [],
      prefix: "made-up",
      shared: [],
    });
    expect(await registered[0]?.run(false)).toEqual({ againInMs: 5000 });
    expect(jobStatus("todo.pull")?.state).toBe("ok");
  } finally {
    for (const s of [...spies, pulled]) {
      s.mockRestore();
    }
    forgetJob("todo.pull");
  }
});

const finalStart = "2026-10-19T10:00:02.100Z";
const finalEnd = "2026-10-19T10:00:03.100Z";
const sourceId = "pendant-1";

const pressRetryStore = (): ReturnType<typeof voiceStore> => {
  const store = voiceStore();
  const start = "2026-10-19T10:00:00.000Z";
  const end = "2026-10-19T10:00:02.000Z";
  const incoming = {
    conversations: [conversationFixture("c1")],
    jobs: [
      {
        captureStart: start,
        captureEnd: finalEnd,
        endedOnSilence: true,
        firstPage: 1,
        lastPage: 2,
        id: "job-1",
        sourceId,
        state: "transcribed",
      },
    ],
    turns: [
      { ...fed(0, start, "p-me", "Me", "c1", true), endAt: end },
      { ...fed(1, finalStart, "p-me", "Me", "c1", true), endAt: finalEnd },
    ],
  };
  apply(store, pageFixture(incoming), finalEnd);
  markPressHandled(store, "previous", start, {
    pressedAt: "2026-10-19T09:59:30.000Z",
    sourceId,
  });
  return store;
};

describe("a spoken request is marked before its button press retires", (): void => {
  for (const table of ["marks", "button_presses"]) {
    test(`retry after a failed ${table} write restores the memory mark exactly once`, async (): Promise<void> => {
      const store = pressRetryStore();
      const press = {
        id: "retry",
        pressedAt: finalStart,
        readyAt: finalEnd,
        sourceId,
      };
      const server = voiceServer({
        "/transcription-jobs/job-1/transcript": () => ({
          turns: [
            { text: "Check my train." },
            {
              text: "Please.",
              captureTiming: {
                at: finalStart,
                text: "Please.",
                words: [[0, SECOND, "Please.".length]],
              },
            },
          ],
        }),
      });
      const pending: Parameters<typeof drainPendingPresses>[1] = new Map();
      const marks = (): number =>
        voiceDbOf(store).query("select refs from marks").all().length;
      const later = new Date("2026-10-19T10:01:00Z");
      try {
        voiceDbOf(store)
          .run(`create temp trigger interrupted before insert on ${table}
          begin select raise(abort, 'simulated interruption'); end`);
        await drainPendingPresses(store, pending, [press], later);
        expect(pending.has(press.id)).toBe(true);
        expect(readTasks()).toHaveLength(1);
        expect(marks()).toBe(0);
        voiceDbOf(store).run("drop trigger interrupted");
        const owed = await drainPendingPresses(store, pending, [], later);
        expect(marks()).toBe(1);
        expect(owed?.toISOString()).toBe(finalStart);
        expect(pending.size).toBe(0);
        expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
          "Check my train.",
        ]);
        // The last word began at the press but finished outside its grace.
        // A repeat has no new words, even with that word in its own turn.
        const repeat = {
          ...press,
          id: "repeat",
          pressedAt: "2026-10-19T10:00:10Z",
        };
        await drainPendingPresses(store, pending, [repeat], later);
        expect(pending.size).toBe(0);
        expect(readTasks().map((t) => t.ask.instruction.quote)).toEqual([
          "Check my train.",
          "",
        ]);
      } finally {
        server.close();
        await rm(LEDGER, { force: true });
      }
    });
  }
});

describe("repeat presses after a lost transcript", (): void => {
  test("a failed press prevents a repeat matching older words", async (): Promise<void> => {
    const store = pressRetryStore();
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({
        turns: [{ text: "Check my train." }, { text: "Book the hotel." }],
      }),
    });
    const first = {
      id: "train",
      sourceId,
      pressedAt: "2026-10-19T10:00:02.000Z",
    };
    const lost = {
      id: "hotel",
      sourceId,
      pressedAt: "2026-10-19T10:00:04.000Z",
    };
    const repeat = {
      id: "repeat",
      sourceId,
      pressedAt: "2026-10-19T10:00:10.000Z",
    };
    try {
      await hearPress(store, first, Date.parse(first.pressedAt));
      recordTranscriptUnavailablePress(store, lost, Date.parse(lost.pressedAt));
      await hearPress(store, repeat, Date.parse(repeat.pressedAt));
      const asks = readTasks().map((t) => t.ask);
      expect(asks.map((a) => a.instruction.quote)).toStrictEqual([
        "Check my train.",
        "",
        "",
      ]);
      expect(asks[1]?.after.transcriptUnavailable).toBe(true);
      expect(asks[2]?.after.noFreshSpeech).toBe(true);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});

test("new speech cannot postpone the first unknown speaker deadline", () => {
  const pending: Pending = new Map();
  const open = () => "open" as const;
  const now = Date.now();
  const t = {
    at: new Date(now).toISOString(),
    conversation: "c1",
    unnamed: true,
  };
  hearings(pending, [t], now, open);
  hearings(pending, [t], now + 39_000, open);
  expect(holdFor(pending, now + 39_000, open)).toBe(1);
  expect(hearings(pending, [], now + 40_000, open)).toHaveLength(1);
});
