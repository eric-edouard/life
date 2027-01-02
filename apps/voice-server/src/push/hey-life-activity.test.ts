import { afterAll, beforeEach, expect, setSystemTime, test } from "bun:test";

import {
  activityIdOf,
  askedOf,
  isFinalPhase,
  phaseOf,
} from "@life/push-relay/apns-request";
import type { HeyLifePhase, LifeActivityPush } from "@life/push-relay/push";
import { sha256Hex } from "@life/server/src/core/hash";
import { ASK_JOIN_GAP_MS } from "@life/server/src/core/quiet";
import {
  heyLifeActivityToken,
  liveActivityStartToken,
  timelineSpans,
  transcriptionJobs,
} from "@voice/db/schema";

import { OWNER_TOKEN, testConfig, testDb } from "../../test-support/testing";
import { createApp } from "../app";
import { services } from "../services";
import {
  followUpPendingOf,
  listEvents,
  listStartTokens,
  owedTokensOf,
  pruneHeyLifeAsks,
  readHeyLifeAsk,
} from "../store/index";
import { heyLifeActivities } from "./hey-life-activity";
import { keptStateOf } from "./life-activity";
import type { ClientPairStatus } from "./life-activity";
import type { ActivitySender } from "./protected-activity";

// Made-up tokens and instants.
const CLIENT_A = "client-phone-a";
const CLIENT_B = "client-phone-b";
const PHONE = "aa".repeat(32);
const OTHER_PHONE = "cc".repeat(32);
const ACTIVITY = "bb".repeat(32);
const OTHER_ACTIVITY = "dd".repeat(32);
const WAKE = { end: 1_798_000_002_000, start: 1_798_000_000_000 };
const AFTER_WINDOW = WAKE.end + ASK_JOIN_GAP_MS + 1000;
const ASK = activityIdOf(WAKE.start);

const env = testDb();
afterAll(env.drop);
afterAll(() => {
  setSystemTime();
});

let sent: { push: LifeActivityPush; token: string }[] = [];
let answer = { body: "", status: 200 };
let clockMs = AFTER_WINDOW;
let pairStatus: (clientId: string) => ClientPairStatus = () => "paired";
const pusher: ActivitySender = (token, push) => {
  sent.push({ push, token });
  return Promise.resolve(answer);
};
const SOURCE = "pendant-test";
/** The activities, told as Life tells them: its phase, and the end with an outcome. */
const over = (...args: Parameters<typeof heyLifeActivities>) => {
  const a = heyLifeActivities(...args);
  return {
    ...a,
    told: (wakeStart: number, phase: HeyLifePhase, asked?: string) =>
      a.told(wakeStart, { asked, isEnd: isFinalPhase(phase), phase }),
    toldWith: (...with_: Parameters<typeof a.told>) => a.told(...with_),
  };
};
const activities = (
  retryMs: number[] = [],
  nowFn: () => number = () => clockMs
) =>
  over(env.db, pusher, {
    isClientPaired: (clientId) => Promise.resolve(pairStatus(clientId)),
    now: nowFn,
    retryMs,
  });
const mark = (
  a: Pick<ReturnType<typeof activities>, "marked">,
  wake: { end: number; start: number },
  hasActivity: boolean,
  askId?: string
) => a.marked(wake, hasActivity, { askId, sourceId: SOURCE });
const pushed = () =>
  sent.map(
    ({ push, token }) =>
      `${push.event}:${Object.keys(phaseOf(push.state))[0]}@${token.slice(0, 2)}`
  );

beforeEach(() => {
  // The store drops an ask a day past its wake, by the real clock: hold that clock by the made-up wake.
  setSystemTime(new Date(AFTER_WINDOW));
  env.reset();
  sent = [];
  answer = { body: "", status: 200 };
  clockMs = AFTER_WINDOW;
  pairStatus = () => "paired";
});

test("a marked wake starts the activity on every phone, and each later state goes to its own token once the phone hands it over", async () => {
  clockMs = WAKE.start + 1500;
  const a = activities();
  await a.tokenStored(PHONE, undefined, CLIENT_A);
  await a.tokenStored(OTHER_PHONE, undefined, CLIENT_B);
  expect(
    listStartTokens(env.db)
      .map((r) => r.token)
      .toSorted()
  ).toEqual([PHONE, OTHER_PHONE].toSorted());
  await mark(a, WAKE, false, ASK);
  // Before the phone hands over the activity's token, a state is kept, never lost.
  expect(await a.transcribing(WAKE.start)).toEqual({
    held: true,
    sent: false,
    taken: true,
  });
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  await a.told(
    WAKE.start,
    { answering: { entry: 12, step: "Reading the calendar" } },
    "What is on tomorrow"
  );
  clockMs = AFTER_WINDOW;
  await a.told(WAKE.start, {
    answered: { entry: 12, firstLine: "Lunch with Sam at noon." },
  });
  expect(pushed().slice(0, 2).toSorted()).toEqual([
    "start:listening@aa",
    "start:listening@cc",
  ]);
  // Listening is shown already: the token gets transcribing, not listening again.
  expect(pushed().slice(2)).toEqual([
    "update:transcribing@bb",
    "update:answering@bb",
    "end:answered@bb",
  ]);
  const last = sent.at(-1)?.push;
  expect(last?.kind === "liveActivity" && last.state.lead).toMatchObject({
    heyLife: { state: { asked: "What is on tomorrow", id: ASK } },
  });
  const timings = listEvents(env.db, {
    limit: 50,
    since: new Date(0).toISOString(),
  })
    .filter((e) => e.name === "apns.sent")
    .map((e) => e.fields);
  expect(timings).toHaveLength(5);
  expect(
    timings
      .slice(0, 4)
      .every((f) => f.about === "liveActivity" && f.msSinceAsked === 1500)
  ).toBe(true);
});

test("a wake that joined the phone's ask starts nothing, and Life's state for it reaches that ask's activity, a millisecond off or not", async () => {
  clockMs = WAKE.start + 1500;
  const a = activities();
  await a.tokenStored(PHONE, undefined, CLIENT_A);
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  const joined = { end: WAKE.start + 9000, start: WAKE.start + 7000 };
  await mark(a, joined, false, ASK);
  expect(sent).toEqual([]);
  // Life names the joined wake's start after the joined window closed, its ISO coding a millisecond short.
  clockMs = joined.end + ASK_JOIN_GAP_MS + 1000;
  expect(
    await a.told(joined.start - 1, {
      answered: { entry: 3, firstLine: "Done." },
    })
  ).toEqual({
    held: false,
    sent: true,
    taken: true,
  });
  expect(pushed()).toEqual(["end:answered@bb"]);
  expect(sent[0]?.push.kind === "liveActivity" && sent[0].push.state.id).toBe(
    ASK
  );
});

test("a final state Apple couldn't take now stays owed, and goes on Life's retry; a step after it never reopens it", async () => {
  const a = activities();
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  answer = { body: '{"reason":"TooManyProviderTokenUpdates"}', status: 429 };
  const final = { answered: { entry: 5, firstLine: "Ten." } };
  expect(await a.told(WAKE.start, final)).toEqual({
    held: false,
    sent: false,
    taken: false,
  });
  answer = { body: "", status: 200 };
  expect(await a.told(WAKE.start, final)).toEqual({
    held: false,
    sent: true,
    taken: true,
  });
  expect(await a.told(WAKE.start, { answering: { entry: 5 } })).toEqual({
    held: false,
    sent: false,
    taken: true,
  });
  expect(pushed()).toEqual(["end:answered@bb", "end:answered@bb"]);
});

test("a state kept for the token survives a restart, and pushes for one ask go in order", async () => {
  await mark(activities(), WAKE, true, ASK);
  await activities().told(
    WAKE.start,
    { answering: { entry: 8 } },
    "Book a table"
  );
  const kept = keptStateOf(readHeyLifeAsk(env.db, ASK)?.latest);
  expect(kept && phaseOf(kept.state)).toEqual({ answering: { entry: 8 } });
  // A new process: the token arrives and the kept state goes.
  const a = activities();
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  await Promise.all([
    a.told(WAKE.start, { answering: { entry: 8, step: "Searching" } }),
    a.told(WAKE.start, { answered: { entry: 8, firstLine: "Booked." } }),
  ]);
  expect(pushed()).toEqual([
    "update:answering@bb",
    "update:answering@bb",
    "end:answered@bb",
  ]);
});

test("a token Apple calls gone is dropped, and nothing more is owed to it", async () => {
  const a = activities();
  await a.tokenStored(PHONE, undefined, CLIENT_A);
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  answer = { body: '{"reason":"ExpiredToken"}', status: 410 };
  expect(await a.told(WAKE.start, { answered: { entry: 3 } })).toMatchObject({
    taken: true,
  });
  expect(owedTokensOf(env.db, ASK, 99)).toEqual([]);
  await mark(
    a,
    { end: WAKE.end + 600_000, start: WAKE.start + 600_000 },
    false
  );
  expect(listStartTokens(env.db)).toEqual([]);
});

test("two phones: each activity gets every state and the end; one Apple calls gone goes alone", async () => {
  const a = activities();
  await mark(a, WAKE, false, ASK);
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  await a.tokenStored(OTHER_ACTIVITY, ASK, CLIENT_B);
  await a.told(WAKE.start, { answering: { entry: 2 } }, "Call the plumber");
  expect(pushed().toSorted()).toEqual([
    "update:answering@bb",
    "update:answering@dd",
  ]);
  sent = [];
  const twoPhones: ActivitySender = (token, push) => {
    sent.push({ push, token });
    return Promise.resolve(
      token === OTHER_ACTIVITY
        ? { body: '{"reason":"Unregistered"}', status: 410 }
        : { body: "", status: 200 }
    );
  };
  const b = over(env.db, twoPhones, {
    isClientPaired: (clientId) => Promise.resolve(pairStatus(clientId)),
    now: () => AFTER_WINDOW,
  });
  expect(
    await b.told(WAKE.start, { answered: { entry: 2, firstLine: "Booked." } })
  ).toEqual({ held: false, sent: true, taken: true });
  expect(pushed().toSorted()).toEqual(["end:answered@bb", "end:answered@dd"]);
  expect(owedTokensOf(env.db, ASK, 99).map((r) => r.token)).toEqual([ACTIVITY]);
});

test("an activity token that comes before the phone's wake post still lets the wake open the ask: its start and transcribing go", async () => {
  const a = activities();
  await a.tokenStored(PHONE, undefined, CLIENT_A);
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  await mark(a, WAKE, false, ASK);
  expect(await a.transcribing(WAKE.start)).toEqual({
    held: false,
    sent: true,
    taken: true,
  });
  expect(pushed()).toEqual(["start:listening@aa", "update:transcribing@bb"]);
  expect(readHeyLifeAsk(env.db, ASK)?.wakeStart.getTime()).toBe(WAKE.start);
});

test("a held state Apple couldn't take when its token came is tried again by the voice server itself", async () => {
  const a = activities([1, 1]);
  await mark(a, WAKE, true, ASK);
  expect(
    await a.told(WAKE.start, { answered: { entry: 4, firstLine: "Done." } })
  ).toMatchObject({ held: true, taken: true });
  answer = { body: '{"reason":"TooManyRequests"}', status: 429 };
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  answer = { body: "", status: 200 };
  await Bun.sleep(20);
  expect(pushed()).toEqual(["end:answered@bb", "end:answered@bb"]);
  expect(
    owedTokensOf(env.db, ASK, readHeyLifeAsk(env.db, ASK)?.latestSeq ?? 0)
  ).toEqual([]);
});

test("an outcome that reached every activity ends the ask: a late phone still gets it, its words go 15 minutes later", async () => {
  const at = Date.now();
  try {
    const a = activities();
    await mark(a, WAKE, false, ASK);
    await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
    await a.told(WAKE.start, { answered: { entry: 6, firstLine: "Noon." } });
    expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(true);
    expect(
      await a.told(WAKE.start, { answering: { entry: 6, step: "Late" } })
    ).toEqual({ held: false, sent: false, taken: true });
    await a.tokenStored(OTHER_ACTIVITY, ASK, CLIENT_B);
    expect(pushed()).toEqual(["end:answered@bb", "end:answered@dd"]);
    setSystemTime(new Date(at + 16 * 60 * 1000));
    pruneHeyLifeAsks(env.db);
    expect(readHeyLifeAsk(env.db, ASK)?.latest).toBeNull();
  } finally {
    setSystemTime();
  }
});

test("hey-life-final-pushed (route): Life is told `stored: false` while Apple refuses the final, so it tries again", async () => {
  const s = services(
    testConfig("http://localhost:1", {
      LIFE_TOKEN_HASH: sha256Hex("test-life-token"),
    }),
    env.db,
    {
      heyLife: heyLifeActivities(env.db, pusher, {
        isClientPaired: (clientId) => Promise.resolve(pairStatus(clientId)),
      }),
      intelligence: null,
      search: null,
    }
  );
  // Wake whose join window already closed so `answered` sends terminal `end`.
  const settledWake = {
    end: Date.now() - ASK_JOIN_GAP_MS - 5000,
    start: Date.now() - ASK_JOIN_GAP_MS - 7000,
  };
  const settledAsk = activityIdOf(settledWake.start);
  await s.heyLife.marked(settledWake, true, {
    askId: settledAsk,
    sourceId: SOURCE,
  });
  const app = createApp(s);
  const putAsDevice = await app.request("/notifications/live-activity-token", {
    body: JSON.stringify({
      askId: settledAsk,
      clientId: CLIENT_A,
      token: ACTIVITY,
    }),
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "application/json",
    },
    method: "PUT",
  });
  expect(putAsDevice.status).toBe(403);
  const put = await app.request("/notifications/live-activity-token", {
    body: JSON.stringify({
      askId: settledAsk,
      clientId: CLIENT_A,
      token: ACTIVITY,
    }),
    headers: {
      Authorization: "Bearer test-life-token",
      "Content-Type": "application/json",
    },
    method: "PUT",
  });
  expect(put.status).toBe(200);
  const tell = async () => {
    const res = await app.request("/notifications/live-activity", {
      body: JSON.stringify({
        around: { agentCount: 0, agents: [], agentsLead: false },
        ask: { wakeStart: new Date(settledWake.start).toISOString() },
        isEnd: true,
        isNews: true,
        phase: { answered: { entry: 9, firstLine: "Yes." } },
      }),
      headers: {
        Authorization: "Bearer test-life-token",
        "Content-Type": "application/json",
      },
      method: "POST",
    });
    expect(res.status).toBe(200);
    const body: unknown = await res.json();
    return body;
  };
  answer = { body: '{"reason":"TooManyRequests"}', status: 429 };
  expect(await tell()).toEqual({ held: false, sent: false, stored: false });
  answer = { body: "", status: 200 };
  expect(await tell()).toEqual({ held: false, sent: true, stored: true });
  expect(pushed()).toEqual(["end:answered@bb", "end:answered@bb"]);
});

test("entry 10 answering during follow-up window stays nonterminal (no early end to new tokens), accepts entry 11, then ends once bounded window closes and refuses later updates", async () => {
  clockMs = WAKE.start + 4000;
  const a = activities();
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  // Entry 10 finishes while user can still be speaking (before Entry 11 exists): MUST send nonterminal `update`!
  await a.told(
    WAKE.start,
    { answered: { entry: 10, firstLine: "Flight at 9." } },
    "check my flight"
  );
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(false);
  expect(pushed()).toEqual(["update:answered@bb"]);

  // A second phone's token arrives while follow-up is still possible: receives nonterminal `update`, NEVER early `end`!
  await a.tokenStored(OTHER_ACTIVITY, ASK, CLIENT_B);
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(false);
  expect(pushed()).toEqual(["update:answered@bb", "update:answered@dd"]);

  // Continuation Entry 11 arrives: updates BOTH live activities cleanly without reopening SQL.
  clockMs = WAKE.start + 8000;
  await a.told(
    WAKE.start,
    { answering: { entry: 11, step: "Checking hotels" } },
    "also check the hotel"
  );
  // Stale retry/end for older Entry 10 is ignored and never overwrites Entry 11.
  expect(
    await a.told(WAKE.start, {
      answered: { entry: 10, firstLine: "Flight at 9." },
    })
  ).toEqual({ held: false, sent: false, taken: true });

  // Entry 11 answers inside the window: nonterminal update first.
  clockMs = WAKE.start + 10_000;
  await a.told(
    WAKE.start,
    { answered: { entry: 11, firstLine: "Hotel confirmed." } },
    "also check the hotel"
  );
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(false);

  // Bounded terminal finalization: once past joinsUntil with no pending speech, finalizeDue sends terminal `end` once.
  clockMs = AFTER_WINDOW;
  await a.finalizeDue();
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(true);
  expect(pushed()).toEqual([
    "update:answered@bb",
    "update:answered@dd",
    "update:answering@bb",
    "update:answering@dd",
    "update:answered@bb",
    "update:answered@dd",
    "end:answered@bb",
    "end:answered@dd",
  ]);
  const last = sent.at(-1)?.push;
  expect(last?.kind === "liveActivity" && askedOf(last.state)).toBe(
    "also check the hotel"
  );

  // Once terminal `end` was sent (`isOver === true`), sender REFUSES all subsequent updates (even a newer entry 12!).
  sent = [];
  expect(
    await a.told(
      WAKE.start,
      { answering: { entry: 12, step: "Too late" } },
      "late continuation"
    )
  ).toEqual({ held: false, sent: false, taken: true });
  expect(sent).toEqual([]);
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(true);
});

test("an ask with a joined wake listens 120 s from its first wake, not from the last", async () => {
  const a = activities();
  await mark(a, WAKE, true, ASK);
  const joined = { end: WAKE.start + 101_000, start: WAKE.start + 100_000 };
  await mark(a, joined, true, ASK);
  env.db
    .insert(timelineSpans)
    .values({
      endAt: new Date(WAKE.start + 150_000),
      facts: {
        audible: [],
        breaks: [],
        pauses: [],
        speech: [
          [
            new Date(WAKE.start + 100_000).toISOString(),
            new Date(WAKE.start + 150_000).toISOString(),
          ],
        ],
        unanalyzed: [],
      },
      firstPage: 1,
      sourceId: SOURCE,
      startAt: new Date(WAKE.start),
    })
    .run();
  expect(followUpPendingOf(env.db, ASK).joinsUntil).toBe(WAKE.start + 120_000);
});

test("pending speech span or in-flight transcription job holds answered activity nonterminal past initial joinsUntil until settled", async () => {
  clockMs = AFTER_WINDOW;
  const a = activities();
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  // Speech span extended up to +25 s -> extends effective joinsUntil to +40 s.
  env.db
    .insert(timelineSpans)
    .values({
      endAt: new Date(WAKE.start + 25_000),
      facts: {
        audible: [],
        breaks: [],
        pauses: [],
        speech: [
          [
            new Date(WAKE.start + 20_000).toISOString(),
            new Date(WAKE.start + 25_000).toISOString(),
          ],
        ],
        unanalyzed: [],
      },
      firstPage: 1,
      sourceId: SOURCE,
      startAt: new Date(WAKE.start),
    })
    .run();
  // Plus an in-flight transcription job covering speech after wakeStart.
  env.db
    .insert(transcriptionJobs)
    .values({
      audioSha256: "deadbeef",
      billableSeconds: 5,
      captureEnd: new Date(WAKE.start + 25_000),
      captureStart: new Date(WAKE.start + 20_000),
      preparedDurationSeconds: 5,
      settings: { keyterms: [], languageCode: "en", numSpeakers: null },
      settingsHash: "h1",
      sourceId: SOURCE,
      state: "queued",
    })
    .run();

  // Entry 10 answers at +18 s (past initial joinsUntil of +17 s): held nonterminal because speech & job are pending!
  await a.told(
    WAKE.start,
    { answered: { entry: 10, firstLine: "Flight at 9." } },
    "check my flight"
  );
  expect(pushed()).toEqual(["update:answered@bb"]);
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(false);

  // Even past the extended speech span (+41 s), the still-queued job keeps it nonterminal.
  clockMs = WAKE.start + 45_000;
  await a.finalizeDue();
  expect(pushed()).toEqual(["update:answered@bb"]);
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(false);

  // Once the job finishes (or hard cap hits), finalizeDue sends terminal `end` cleanly.
  env.db.update(transcriptionJobs).set({ state: "completed" }).run();
  await a.finalizeDue();
  expect(pushed()).toEqual(["update:answered@bb", "end:answered@bb"]);
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(true);
});

test("an answer to a closed request ends at once: no speech or recording after it is waited for", async () => {
  for (const isClosedFirst of [true, false]) {
    env.reset();
    sent = [];
    clockMs = WAKE.start + 8000;
    const a = activities();
    await mark(a, WAKE, true, ASK);
    await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
    env.db
      .insert(transcriptionJobs)
      .values({
        audioSha256: "deadbeef",
        billableSeconds: 5,
        captureEnd: new Date(WAKE.start + 7000),
        captureStart: new Date(WAKE.start),
        preparedDurationSeconds: 5,
        settings: { keyterms: [], languageCode: "en", numSpeakers: null },
        settingsHash: "h1",
        sourceId: SOURCE,
        state: "queued",
      })
      .run();
    const close = () => a.closed(WAKE.start, WAKE.start + 4000);
    if (isClosedFirst) await close();
    await a.told(
      WAKE.start,
      { answered: { entry: 10, firstLine: "Flight at 9." } },
      "check my flight"
    );
    if (!isClosedFirst) await close();
    expect(pushed()).toEqual([
      ...(isClosedFirst ? [] : ["update:answered@bb"]),
      "end:answered@bb",
    ]);
    expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(true);
  }
});

test("revoking phone A clears only A's tokens while still-paired phone B keeps receiving active ask updates and future starts", async () => {
  const s = services(
    testConfig("http://localhost:1", {
      LIFE_TOKEN_HASH: sha256Hex("test-life-token"),
      READ_TOKEN_HASH: sha256Hex("test-read-token"),
    }),
    env.db,
    {
      heyLife: heyLifeActivities(env.db, pusher, {
        isClientPaired: (clientId) => Promise.resolve(pairStatus(clientId)),
        now: () => clockMs,
        retryMs: [],
      }),
      intelligence: null,
      search: null,
    }
  );
  const app = createApp(s);
  await s.heyLife.tokenStored(PHONE, undefined, CLIENT_A);
  await s.heyLife.tokenStored(OTHER_PHONE, undefined, CLIENT_B);
  await mark(s.heyLife, WAKE, false, ASK);
  await s.heyLife.tokenStored(ACTIVITY, ASK, CLIENT_A);
  await s.heyLife.tokenStored(OTHER_ACTIVITY, ASK, CLIENT_B);
  sent = [];

  // DEVICE and READ tokens are refused DELETE /notifications/live-activity-tokens.
  const delAsDevice = await app.request(
    `/notifications/live-activity-tokens?clientId=${CLIENT_A}`,
    {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
      method: "DELETE",
    }
  );
  expect(delAsDevice.status).toBe(403);
  const delAsRead = await app.request(
    `/notifications/live-activity-tokens?clientId=${CLIENT_A}`,
    {
      headers: { Authorization: "Bearer test-read-token" },
      method: "DELETE",
    }
  );
  expect(delAsRead.status).toBe(403);

  // LIFE revokes phone A alone while phone B stays paired (`clearAsks` false).
  pairStatus = (clientId) => (clientId === CLIENT_A ? "revoked" : "paired");
  const del = await app.request(
    `/notifications/live-activity-tokens?clientId=${CLIENT_A}`,
    {
      headers: { Authorization: "Bearer test-life-token" },
      method: "DELETE",
    }
  );
  expect(del.status).toBe(200);
  expect(await del.json()).toEqual({
    activityTokens: 1,
    asksCleared: 0,
    cleared: true,
    startTokens: 1,
  });

  // Active ask update goes only to phone B, never phone A.
  await s.heyLife.told(WAKE.start, {
    asked: "check my flight",
    isEnd: false,
    phase: { answering: { entry: 1, step: "Checking" } },
  });
  expect(pushed()).toEqual(["update:answering@dd"]);

  // Future ask push-to-start goes only to phone B, never phone A.
  sent = [];
  const nextWake = { end: WAKE.start + 90_000, start: WAKE.start + 88_000 };
  await mark(s.heyLife, nextWake, false, activityIdOf(nextWake.start));
  expect(pushed()).toEqual(["start:listening@cc"]);
});

test("missed DELETE followed by restart and autonomous finalization fails closed when Life is unavailable and drops revoked A while preserving late-arriving phone B replay", async () => {
  clockMs = WAKE.start + 4000;
  const beforeRestart = activities();
  await mark(beforeRestart, WAKE, true, ASK);
  await beforeRestart.tokenStored(ACTIVITY, ASK, CLIENT_A);
  // Answer lands during follow-up window (nonterminal); phone B has not registered its activity token yet.
  await beforeRestart.told(
    WAKE.start,
    { answered: { entry: 10, firstLine: "Flight at 9." } },
    "check my flight"
  );
  expect(pushed()).toEqual(["update:answered@bb"]);
  sent = [];

  // Phone A is revoked while voice-server is unreachable (DELETE missed). Clock passes follow-up window.
  clockMs = AFTER_WINDOW;
  pairStatus = () => "unavailable";
  const afterRestartUnavailable = activities();
  await afterRestartUnavailable.finalizeDue();
  // Fail closed: zero pushes sent, token retained until Life is reachable.
  expect(pushed()).toEqual([]);
  expect(owedTokensOf(env.db, ASK, 99).map((r) => r.token)).toEqual([ACTIVITY]);

  // Life comes back reporting A revoked and B still paired; autonomous finalizeDue drops A without sending
  // and preserves bounded replay so late-arriving phone B still receives the answer.
  pairStatus = (clientId) => (clientId === CLIENT_A ? "revoked" : "paired");
  const afterRestartRevoked = activities();
  await afterRestartRevoked.finalizeDue();
  expect(pushed()).toEqual([]);
  expect(owedTokensOf(env.db, ASK, 99)).toEqual([]);
  expect(readHeyLifeAsk(env.db, ASK)?.latest).not.toBeNull();

  // Still-paired phone B registers late within the retention window and receives the terminal answer.
  await afterRestartRevoked.tokenStored(OTHER_ACTIVITY, ASK, CLIENT_B);
  expect(pushed()).toEqual(["end:answered@dd"]);
});

test("revoking the last paired phone (clearAsks=1) clears held words on both active and completed isOver asks immediately", async () => {
  const a = activities();
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  await a.told(
    WAKE.start,
    { answered: { entry: 12, firstLine: "Done." } },
    "private words"
  );
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(true);
  expect(readHeyLifeAsk(env.db, ASK)?.latest).not.toBeNull();

  const cleared = a.clearTokens({ clearAsks: true, clientId: CLIENT_A });
  expect(cleared).toEqual({
    activityTokens: 1,
    asksCleared: 1,
    startTokens: 0,
  });
  expect(readHeyLifeAsk(env.db, ASK)?.latest).toBeNull();
  expect(owedTokensOf(env.db, ASK, 99)).toEqual([]);
});

test("unattributed pre-migration rows (client_id IS NULL) are dropped without sending on start and update delivery", async () => {
  const now = new Date(WAKE.start);
  env.db
    .insert(liveActivityStartToken)
    .values({ clientId: null, token: PHONE, updatedAt: now })
    .run();
  const a = activities();
  await mark(a, WAKE, false, ASK);
  expect(pushed()).toEqual([]);
  expect(listStartTokens(env.db)).toEqual([]);

  env.db
    .insert(heyLifeActivityToken)
    .values({
      askId: ASK,
      clientId: null,
      sentSeq: 0,
      token: ACTIVITY,
      updatedAt: now,
    })
    .run();
  await a.told(
    WAKE.start,
    { answered: { entry: 1, firstLine: "Secret" } },
    "secret ask"
  );
  expect(pushed()).toEqual([]);
  expect(owedTokensOf(env.db, ASK, 99)).toEqual([]);
});

test("push-to-start retries with a fresh pairing check when Life is temporarily unavailable, sending to paired B and dropping revoked A on recovery", async () => {
  const a = activities([10, 50]);
  await a.tokenStored(PHONE, undefined, CLIENT_A);
  await a.tokenStored(OTHER_PHONE, undefined, CLIENT_B);

  pairStatus = () => "unavailable";
  await mark(a, WAKE, false, ASK);
  // Initial try failed closed: zero pushes sent, both start tokens retained for retry.
  expect(pushed()).toEqual([]);
  expect(listStartTokens(env.db).length).toBe(2);

  // Life recovers reporting A revoked and B still paired; bounded retry delivers to B and drops A.
  pairStatus = (clientId) => (clientId === CLIENT_A ? "revoked" : "paired");
  await Bun.sleep(40);
  expect(pushed()).toEqual(["start:listening@cc"]);
  expect(listStartTokens(env.db).map((r) => r.token)).toEqual([OTHER_PHONE]);
});

test("stale push-to-start retry for revoked client A never deletes the same token re-registered under new client B", async () => {
  const a = activities([15, 50]);
  await a.tokenStored(PHONE, undefined, CLIENT_A);

  pairStatus = () => "unavailable";
  await mark(a, WAKE, false, ASK);
  expect(pushed()).toEqual([]);

  // While retry for CLIENT_A is pending, phone re-pairs as CLIENT_B with the same start token.
  await a.tokenStored(PHONE, undefined, CLIENT_B);
  pairStatus = (clientId) => (clientId === CLIENT_A ? "revoked" : "paired");
  await Bun.sleep(40);

  // Stale retry saw CLIENT_A revoked and did not send, and did NOT delete CLIENT_B's registration.
  expect(pushed()).toEqual([]);
  expect(listStartTokens(env.db)).toEqual([
    { clientId: CLIENT_B, token: PHONE },
  ]);
});

const AROUND = {
  agentCount: 1,
  agents: [{ isSilent: false, title: "Bike repair" }],
  agentsLead: false,
};

test("Life's hold for the agents an answer handed work to outlives the follow-up window, a sweep, a restart and his request closing; its end ends it", async () => {
  const a = activities();
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  const phase = { answered: { entry: 3, firstLine: "On it." } };
  await a.toldWith(WAKE.start, { around: AROUND, isEnd: false, phase });
  await activities().finalizeDue();
  await a.closed(WAKE.start, WAKE.end + 1000);
  expect(pushed()).toEqual(["update:answered@bb"]);
  await a.toldWith(WAKE.start, { isEnd: true, phase });
  expect(pushed()).toEqual(["update:answered@bb", "end:answered@bb"]);
});

test("a retried start for an older wake never comes up over a newer ask", async () => {
  const a = activities([1]);
  await a.tokenStored(PHONE, undefined, CLIENT_A);
  pairStatus = () => "unavailable";
  await mark(a, WAKE, false, ASK);
  await a.toldTyped("0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f", WAKE.end + 9000, {
    isEnd: false,
    phase: { answering: { entry: 4 } },
  });
  pairStatus = () => "paired";
  await Bun.sleep(20);
  expect(sent).toEqual([]);
});

test("an ambiguous start never retries for a phone that already registered its activity", async () => {
  const a = activities([15]);
  await a.tokenStored(PHONE, undefined, CLIENT_A);
  await a.tokenStored(OTHER_PHONE, undefined, CLIENT_B);
  answer = { status: 502, body: "APNsUnreachable" };
  await mark(a, WAKE, false, ASK);
  await a.tokenStored(ACTIVITY, ASK, CLIENT_A);
  answer = { status: 200, body: "" };
  await Bun.sleep(45);
  expect(pushed().toSorted()).toEqual([
    "start:listening@aa",
    "start:listening@cc",
    "start:listening@cc",
  ]);
});

test("clearing a still-paired phone during backoff cancels its cached start", async () => {
  const a = activities([15]);
  await a.tokenStored(PHONE, undefined, CLIENT_A);
  answer = { status: 502, body: "APNsUnreachable" };
  await mark(a, WAKE, false, ASK);
  a.clearTokens({ clientId: CLIENT_A });
  await Bun.sleep(45);
  expect(pushed()).toEqual(["start:listening@aa"]);
});
