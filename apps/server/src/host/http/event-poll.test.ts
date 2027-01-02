import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname } from "node:path";

import * as lifeClock from "../../core/clock";
import * as fileTrigger from "../../core/file-trigger";
import { appendJsonl } from "../../core/jsonl";
import { CHAT_CHANGES, CHAT_CHANGES_WRITTEN } from "../../core/paths";
import * as channels from "../../events/channel-events-poll";
import * as events from "../../events/events";
import * as corrections from "../../memory/corrections/corrections";
import { answerSubmittedRequest } from "../../memory/needs-owner/answer-submitted-request";
import { recordDelivered } from "../../memory/owner-requests/record-delivered";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
  withdrawnOf,
} from "../../memory/owner-requests/submitted-request-events";
import { MESSAGES_ARRIVED } from "../../sources/archive/archived";
import { CHAT_MARKS } from "../messaging/chat-marks";
import { openChatChanges, recordChatChanges } from "../messaging/chat-sync";
import { pollEvents, pollEventsHeld, waitForEvents } from "./event-poll";

const realOnFileChange = fileTrigger.onFileChange;
/**
 * Every held poll's file trigger as it asked for it, and each of its runs (`byFallback`). Its fallback is then put 10 min
 * off: a hold answered before its deadline was answered by its watch.
 */
let triggers: Parameters<typeof fileTrigger.onFileChange>[0][] = [];
let triggerRuns: boolean[] = [];
const watchWithRealFiles = (
  t: Parameters<typeof fileTrigger.onFileChange>[0]
): ReturnType<typeof fileTrigger.onFileChange> => {
  triggers.push(t);
  return realOnFileChange({
    ...t,
    fallbackMs: 10 * 60_000,
    run: (byFallback) => {
      triggerRuns.push(byFallback);
      return t.run(byFallback);
    },
  });
};
const watchOnly = spyOn(fileTrigger, "onFileChange").mockImplementation(
  watchWithRealFiles
);
beforeEach(() => {
  triggers = [];
  triggerRuns = [];
  rmSync(OWNER_REQUESTS, { force: true });
});
afterAll(() => {
  watchOnly.mockRestore();
});

// Regression (long-poll-wait, 6 Dec 2026): a client polled every second (273k polls a day, 0.06% with an event).
// A held poll answers when its event's file is written, at its deadline, or when the caller goes.
const T3_TEST = { id: "t3-test", kind: "agent" } as const;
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
const held = (wait: number, abort: AbortSignal) =>
  pollEventsHeld(
    { arguments: {}, cursor: null, name: "requestForOwner.answered", wait },
    "t3-test",
    T3_TEST,
    abort
  );

test(
  "long-poll-wait: a held poll ends when its caller goes; without `wait` it answers at once",
  async () => {
    const gone = new AbortController();
    const started = performance.now();
    const answer = held(LONG_HOLD_MS, gone.signal);
    await Bun.sleep(100);
    gone.abort();
    expect((await answer).events).toEqual([]);
    expect(performance.now() - started).toBeLessThan(LONG_HOLD_MS);
    // Unheld: it answers with no signal, deadline or abort to end it.
    await pollEventsHeld(
      { arguments: {}, cursor: null, name: "requestForOwner.answered" },
      "t3-test",
      T3_TEST,
      new AbortController().signal
    );
  },
  2 * LONG_HOLD_MS
);

test(
  "long-poll-wait: a held owner request poll answers when his answer's line is written, from the cursor it carried",
  async () => {
    const id = "dec_0000000000d1";
    const at = new Date(Date.now() - 60_000);
    appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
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
        schemaVersion: OWNER_REQUESTS_VERSION,
        title: "Go",
      },
    ]);
    recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, at);
    const first = await pollEvents(
      { arguments: {}, cursor: null, name: "requestForOwner.answered" },
      "t3-test",
      T3_TEST
    );
    const started = performance.now();
    const answer = pollEventsHeld(
      {
        arguments: {},
        cursor: first.cursor,
        name: "requestForOwner.answered",
        wait: LONG_HOLD_MS,
      },
      "t3-test",
      T3_TEST,
      new AbortController().signal
    );
    await Bun.sleep(200);
    await answerSubmittedRequest(id, ["yes"], undefined, { via: "connector" });
    await signalUntil(OWNER_REQUESTS, answer);
    const r = await answer;
    expect(r.events.map((e) => e.name)).toEqual(["requestForOwner.answered"]);
    expect(performance.now() - started).toBeLessThan(LONG_HOLD_MS);
    expectWatchAnswered(OWNER_REQUESTS);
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
      };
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
  const before = {
    cuts: new Map(),
    deletedAt: new Map(),
    hidden: new Map(),
    oldHashes: new Set<string>(),
    refs: new Set<string>(),
  };
  const after = {
    ...before,
    refs: new Set(["msg:whatsapp|the-made-up-secret"]),
  };
  let deletions = before;
  const hidden = spyOn(corrections, "deletionsNow").mockImplementation(
    () => deletions
  );
  let isArrived = false;
  const read = spyOn(channels, "pollChannelEvents").mockImplementation(
    // A call about the hidden words, once it arrives, handed only while nothing hides them.
    (_p, hiddenOf) =>
      Promise.resolve({
        cursor: "c",
        events:
          isArrived && hiddenOf() !== after
            ? [
                {
                  data: {},
                  eventId: "call_made_up",
                  name: "call.ended",
                  timestamp: "2026-11-20T10:00:00.000Z",
                },
              ]
            : [],
        hasMore: false,
        nextPollMs: 1000,
        resultType: "complete",
        truncated: false,
      })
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
    expect(hidden).toHaveBeenCalled();
  } finally {
    hidden.mockRestore();
    read.mockRestore();
  }
});

test(
  "messages-arrived-stamp: a held message poll answers when the archive marks a message arrived, not at its 10 s re-poll",
  async () => {
    let isArrived = false;
    const read = spyOn(events, "pollMessagesReceived").mockImplementation(() =>
      Promise.resolve({
        cursor: isArrived ? "c2" : "c1",
        events: isArrived
          ? [
              {
                data: {
                  at: "2026-11-20T10:00:00.000Z",
                  chat: "chat:1",
                  id: "m1",
                  person: null,
                  source: "whatsapp",
                },
                eventId: "m1",
                name: "message.received",
                timestamp: "2026-11-20T10:00:00.000Z",
              },
            ]
          : [],
        hasMore: false,
        nextPollMs: 1000,
        resultType: "complete",
        truncated: false,
      })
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
// stamp after each commit, and his app's held `chat.changed` poll wakes on it (or on the marks or the requests for the owner).
test("chat-changed-wakes-on-stamp: the stamp notification answers a held WAL poll without a fallback; no stamp, no wake; never an agent's", async () => {
  const OwnerReader = { kind: "owner" } as const;
  for (const end of ["", "-wal", "-shm"]) {
    rmSync(`${CHAT_CHANGES}${end}`, { force: true });
  }
  await rm(CHAT_CHANGES_WRITTEN, { force: true });
  const writer = openChatChanges(CHAT_CHANGES);
  const now = Date.now();
  const at = new Date(now).toISOString();
  const deps = { now: () => now, stamp: CHAT_CHANGES_WRITTEN };
  const gone = new AbortController();
  const chatChanged = (cursor: string | null, wait?: number) =>
    pollEventsHeld(
      { arguments: {}, cursor, name: "chat.changed", wait },
      undefined,
      OwnerReader,
      gone.signal
    );
  // FileTrigger's real watcher has its own tests. Here every read is awaited and only the stamp's notification is delivered.
  const initialReads: Promise<unknown>[] = [];
  watchOnly.mockImplementation((t) => {
    triggers.push(t);
    initialReads.push(Promise.resolve(t.run(false)));
    return (): undefined => undefined;
  });
  let hold: ReturnType<typeof pollEventsHeld> | undefined;
  let isAnswered = false;
  try {
    const start = await chatChanged(null);
    hold = chatChanged(start.cursor, LONG_HOLD_MS).then((result) => {
      isAnswered = true;
      return result;
    });
    await Promise.all(initialReads);
    // A commit alone writes the held-open WAL, which is deliberately outside the watched files.
    writer
      .query(
        "insert into changes (at, chat, source, changes) values (?, 'chat:line|!a', 'line', '[\"message\"]')"
      )
      .run(at);
    expect(isAnswered).toBe(false);
    expect(await Bun.file(CHAT_CHANGES_WRITTEN).exists()).toBe(false);
    const isWatched = (file: string) =>
      triggers.some((t) => t.dir === dirname(file) && t.named(basename(file)));
    expect(
      [
        CHAT_CHANGES_WRITTEN,
        CHAT_MARKS,
        OWNER_REQUESTS,
        `${CHAT_CHANGES}-wal`,
      ].map(isWatched)
    ).toEqual([true, true, true, false]);
    recordChatChanges(writer, deps, [
      { changes: ["receipt"], chat: "chat:line|!a", source: "line" },
    ]);
    expect(await Bun.file(CHAT_CHANGES_WRITTEN).text()).toBe(at);
    expect(isAnswered).toBe(false);
    const stamp = triggers.find(
      (t) =>
        t.dir === dirname(CHAT_CHANGES_WRITTEN) &&
        t.named(basename(CHAT_CHANGES_WRITTEN))
    );
    if (stamp === undefined) {
      throw new Error("chat change stamp was not watched");
    }
    await stamp.run(false);
    const r = await hold;
    expect(r.events.map((e) => e.data)).toEqual([
      expect.objectContaining({ changes: ["message"], chat: "chat:line|!a" }),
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
    gone.abort();
    await Promise.allSettled(hold ? [hold] : []);
    watchOnly.mockImplementation(watchWithRealFiles);
    writer.close();
  }
});

// Regression (outside-agent-wait, 9 Dec 2026): a T3 thread outside the agent service is woken by Life's events through `bun life
// events wait`: it holds again from the cursor it reached until there is news, as the owner, touching no agent service state.
test("outside-agent-wait: waiting holds again from the cursor it reached until an event comes, a cut empty page read past", async () => {
  const cursors: (string | null)[] = [];
  const read = spyOn(events, "pollMessagesReceived").mockImplementation((p) => {
    cursors.push(p.cursor);
    const isNews = cursors.length === 3;
    return Promise.resolve({
      cursor: `c${cursors.length}`,
      events: isNews
        ? [
            {
              data: {
                at: "2026-11-20T10:00:00.000Z",
                chat: "chat:1",
                id: "m1",
                person: null,
                source: "whatsapp",
              },
              eventId: "m1",
              name: "message.received",
              timestamp: "2026-11-20T10:00:00.000Z",
            },
          ]
        : [],
      hasMore: false,
      nextPollMs: 1000,
      resultType: "complete",
      truncated: false,
    });
  });
  try {
    const news = await waitForEvents(
      { arguments: {}, cursor: null, name: "message.received" },
      50
    );
    expect(news?.events.map((e) => e.eventId)).toEqual(["m1"]);
    expect(news?.cursor).toBe("c3");
    expect(cursors).toEqual([null, "c1", "c2"]);
    // Nobody left to hear it (2 Jan 2027: waits of closed ssh sessions stayed for days): it ends at its hold's end.
    let holds = 0;
    cursors.length = 3;
    expect(
      await waitForEvents(
        { arguments: {}, cursor: "c3", name: "message.received" },
        5,
        () => (holds += 1) < 2
      )
    ).toBeUndefined();
  } finally {
    read.mockRestore();
  }
});

// Regression case: outside-agent-card-wait (28 Dec 2026). The owner's own thread waits on one card it asked, by its id.
test("outside-agent-card-wait: an answer given before the wait is news, another card's is not, and only the owner may ask", async () => {
  const at = new Date(Date.now() - 60_000);
  const askCard = (id: string, asker: string) => {
    appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
      {
        asker,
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
        question: `Go ${id}?`,
        schemaVersion: OWNER_REQUESTS_VERSION,
        title: "Go",
      },
    ]);
    recordDelivered(id, { rules: ["good moment"], verdict: "deliver" }, at);
  };
  const [mine, other] = ["dec_0000000000e1", "dec_0000000000e2"];
  askCard(mine, "owner");
  askCard(other, "t3-test");
  const card = { arguments: {}, cursor: null, name: mine };
  const owner = { kind: "owner" } as const;
  await answerSubmittedRequest(other, ["no"], undefined, { via: "connector" });
  expect((await pollEvents(card, undefined, owner)).events).toEqual([]);
  await answerSubmittedRequest(mine, ["yes"], undefined, { via: "connector" });
  await Bun.sleep(2);
  const news = await waitForEvents(card, 50);
  expect(news?.events.map((e) => [e.name, e.data])).toMatchObject([
    ["requestForOwner.answered", { answer: { options: ["yes"] }, id: mine }],
  ]);
  // Past its cursor the same answer is old.
  expect(
    (
      await pollEvents(
        { ...card, cursor: news?.cursor ?? null },
        undefined,
        owner
      )
    ).events
  ).toEqual([]);
  // Its asker's own withdrawal ends the wait too: the card is gone.
  const gone = "dec_0000000000e3";
  askCard(gone, "t3-test");
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    withdrawnOf(gone, new Date(), "no longer needed"),
  ]);
  await Bun.sleep(2);
  expect(
    (await waitForEvents({ ...card, name: gone }, 50))?.events
  ).toMatchObject([
    {
      data: { id: gone, why: "no longer needed" },
      name: "requestForOwner.withdrawn",
    },
  ]);
  await expect(pollEvents(card, "t3-test", T3_TEST)).rejects.toThrow(
    "No event"
  );
  await expect(
    pollEvents({ ...card, name: "dec_0000000000ff" }, undefined, owner)
  ).rejects.toThrow("No card");
});

// Regression case: event-replay-max-age.
test("event-replay-max-age: age filtering advances old pages, keeps the boundary and reports a held gap", async () => {
  const now = Date.parse("2026-01-02T03:04:05Z");
  const frozen = spyOn(lifeClock, "clock").mockImplementation(
    () => new Date(now)
  );
  const item = (id: string, at: number) => ({
    data: {
      at: new Date(at).toISOString(),
      chat: "chat:1",
      id,
      person: null,
      source: "whatsapp",
    },
    eventId: id,
    name: "message.received" as const,
    timestamp: new Date(at).toISOString(),
  });
  const response = {
    cursor: "past-page",
    events: [
      item("old", now - 1001),
      item("boundary", now - 1000),
      item("new", now),
    ],
    hasMore: true,
    nextPollMs: 1000,
    resultType: "complete" as const,
    truncated: false,
  };
  const read = spyOn(events, "pollMessagesReceived").mockResolvedValue(
    response
  );
  const p = { arguments: {}, cursor: "before", name: "message.received" };
  try {
    expect(
      (await pollEvents(p, undefined, { kind: "owner" })).events
    ).toHaveLength(3);
    response.events[1] = {
      ...item("boundary", now - 1000),
      timestamp: new Date(now - 1000).toISOString().replace("Z", "+00:00"),
    };
    const bounded = await pollEvents({ ...p, maxAgeMs: 1000 }, undefined, {
      kind: "owner",
    });
    expect(bounded.events.map((e) => e.eventId)).toEqual(["boundary", "new"]);
    expect([bounded.cursor, bounded.hasMore, bounded.truncated]).toEqual([
      "past-page",
      true,
      true,
    ]);
    expect(
      (
        await pollEvents({ ...p, maxAgeMs: 0 }, undefined, { kind: "owner" })
      ).events.map((e) => e.eventId)
    ).toEqual(["new"]);
    read.mockResolvedValue({
      ...response,
      events: [item("old", now - 1001)],
      hasMore: false,
    });
    const gap = await pollEventsHeld(
      { ...p, maxAgeMs: 1000, wait: LONG_HOLD_MS },
      undefined,
      { kind: "owner" },
      new AbortController().signal
    );
    expect([gap.events, gap.cursor, gap.truncated]).toEqual([
      [],
      "past-page",
      true,
    ]);
    expect(events.PollParams.safeParse({ ...p, maxAgeMs: -1 }).success).toBe(
      false
    );
    expect(events.PollParams.safeParse({ ...p, maxAgeMs: 0.5 }).success).toBe(
      false
    );
  } finally {
    read.mockRestore();
    frozen.mockRestore();
  }
});

test("pollEvents maps domain EventPollError refusals to MCP ProtocolError codes", async () => {
  const read = spyOn(events, "pollMessagesReceived").mockRejectedValueOnce(
    new events.EventPollError("not_found", "No event no.such.event", {
      kind: "event",
    })
  );
  try {
    await expect(
      pollEvents(
        { arguments: {}, cursor: null, name: "no.such.event" },
        undefined,
        { kind: "owner" }
      )
    ).rejects.toMatchObject({
      code: -32_023,
      data: { kind: "event" },
    });
    read.mockRejectedValueOnce(
      new events.EventPollError("invalid_params", "bad filter")
    );
    await expect(
      pollEvents(
        { arguments: {}, cursor: null, name: "message.received" },
        undefined,
        { kind: "owner" }
      )
    ).rejects.toMatchObject({
      code: -32_602,
    });
  } finally {
    read.mockRestore();
  }
});

test("abort during a stalled read (before or after deadline) immediately resolves and frees heldPolls slots", async () => {
  const releases: (() => void)[] = [];
  const read = spyOn(events, "pollMessagesReceived").mockImplementation(
    () =>
      new Promise((resolve) => {
        releases.push(() =>
          resolve({
            cursor: "c1",
            events: [],
            hasMore: false,
            nextPollMs: 1000,
            resultType: "complete",
            truncated: false,
          })
        );
      })
  );
  try {
    // 1. Disconnect during a stalled read resolves immediately without waiting for the read.
    const c1 = new AbortController();
    const p1 = waitForEvents(
      { arguments: {}, cursor: null, name: "message.received" },
      5000,
      () => true,
      c1.signal
    );
    await Bun.sleep(10);
    const t0 = performance.now();
    c1.abort();
    expect(await p1).toBeUndefined();
    expect(performance.now() - t0).toBeLessThan(1500);

    // 2. Deadline fires while the read is stalled, THEN client disconnects before the read settles:
    // abort must still settle immediately and release the slot.
    const c2 = new AbortController();
    const p2 = pollEventsHeld(
      { arguments: {}, cursor: "c0", name: "message.received", wait: 15 },
      undefined,
      { kind: "owner" },
      c2.signal
    );
    await Bun.sleep(35);
    const t1 = performance.now();
    c2.abort();
    expect(await p2).toMatchObject({ cursor: "c0", events: [] });
    expect(performance.now() - t1).toBeLessThan(1500);

    // 3. Saturating MAX_HELD_POLLS (32) refuses the 33rd, and aborting one stalled hold frees a slot immediately.
    const controllers = Array.from({ length: 32 }, () => new AbortController());
    const holds = controllers.map((c) =>
      waitForEvents(
        { arguments: {}, cursor: null, name: "message.received" },
        5000,
        () => true,
        c.signal
      )
    );
    await Bun.sleep(15);
    await expect(
      waitForEvents(
        { arguments: {}, cursor: null, name: "message.received" },
        5000,
        () => true,
        new AbortController().signal
      )
    ).rejects.toThrow(/too many polls/);
    controllers[0]?.abort();
    await holds[0];
    const recovery = new AbortController();
    const recovered = waitForEvents(
      { arguments: {}, cursor: null, name: "message.received" },
      5000,
      () => true,
      recovery.signal
    );
    await Bun.sleep(10);
    recovery.abort();
    expect(await recovered).toBeUndefined();
    for (const c of controllers.slice(1)) {
      c.abort();
    }
    await Promise.all(holds.slice(1));
  } finally {
    for (const release of releases) {
      release();
    }
    read.mockRestore();
  }
});
