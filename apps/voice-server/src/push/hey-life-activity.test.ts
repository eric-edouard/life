import { afterAll, beforeEach, expect, setSystemTime, test } from "bun:test";

import type { Pusher } from "@life/push-relay/apns-request";
import { activityIdOf } from "@life/push-relay/apns-request";
import type { RelayPush } from "@life/push-relay/push";
import { HeyLifeActivityPush } from "@life/push-relay/push";
import { sha256Hex } from "@life/server/src/core/hash";

import { createApp } from "../app";
import { services } from "../services";
import {
  listEvents,
  listStartTokens,
  owedTokensOf,
  pruneHeyLifeAsks,
  readHeyLifeAsk,
} from "../store/index";
import { OWNER_TOKEN, testConfig, testDb } from "../test-support/testing";
import { heyLifeActivities } from "./hey-life-activity";

// Made-up tokens and instants.
const PHONE = "aa".repeat(32);
const OTHER_PHONE = "cc".repeat(32);
const ACTIVITY = "bb".repeat(32);
const OTHER_ACTIVITY = "dd".repeat(32);
const WAKE = { end: 1_798_000_002_000, start: 1_798_000_000_000 };
const ASK = activityIdOf(WAKE.start);

const env = testDb();
afterAll(env.drop);

let sent: { push: RelayPush; token: string }[] = [];
let answer = { body: "", status: 200 };
const pusher: Pusher = (token, push) => {
  sent.push({ push, token });
  return Promise.resolve(answer);
};
const SOURCE = "pendant-test";
const activities = (retryMs: number[] = []) =>
  heyLifeActivities(env.db, pusher, { now: () => WAKE.start + 1500, retryMs });
const mark = (
  a: ReturnType<typeof activities>,
  wake: { end: number; start: number },
  hasActivity: boolean,
  askId?: string
) => a.marked(wake, hasActivity, { askId, sourceId: SOURCE });
const pushed = () =>
  sent.map(({ push, token }) =>
    push.kind === "heyLife.activity"
      ? `${push.event}:${Object.keys(push.state.phase)[0]}@${token.slice(0, 2)}`
      : push.kind
  );

beforeEach(() => {
  env.reset();
  sent = [];
  answer = { body: "", status: 200 };
});

test("a marked wake starts the activity on every phone, and each later state goes to its own token once the phone hands it over", async () => {
  const a = activities();
  await a.tokenStored(PHONE);
  await a.tokenStored(OTHER_PHONE);
  expect(listStartTokens(env.db).toSorted()).toEqual(
    [PHONE, OTHER_PHONE].toSorted()
  );
  await mark(a, WAKE, false, ASK);
  // Before the phone hands over the activity's token, a state is kept, never lost.
  expect(await a.transcribing(WAKE.start)).toEqual({
    held: true,
    sent: false,
    taken: true,
  });
  await a.tokenStored(ACTIVITY, ASK);
  await a.told(
    WAKE.start,
    { answering: { entry: 12, step: "Reading the calendar" } },
    "What is on tomorrow"
  );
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
  expect(last?.kind === "heyLife.activity" && last.state).toMatchObject({
    asked: "What is on tomorrow",
    id: ASK,
  });
  const timings = listEvents(env.db, {
    limit: 50,
    since: new Date(0).toISOString(),
  })
    .filter((e) => e.name === "apns.sent")
    .map((e) => e.fields);
  expect(timings).toHaveLength(5);
  expect(
    timings.every((f) => f.about === "heyLife" && f.msSinceWake === 1500)
  ).toBe(true);
});

test("a wake that joined the phone's ask starts nothing, and Life's state for it reaches that ask's activity, a millisecond off or not", async () => {
  const a = activities();
  await a.tokenStored(PHONE);
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK);
  const joined = { end: WAKE.start + 9000, start: WAKE.start + 7000 };
  await mark(a, joined, false, ASK);
  expect(sent).toEqual([]);
  // Life names the joined wake's start, its ISO coding a millisecond short.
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
  expect(
    sent[0]?.push.kind === "heyLife.activity" && sent[0].push.state.id
  ).toBe(ASK);
});

test("a final state Apple couldn't take now stays owed, and goes on Life's retry; a step after it never reopens it", async () => {
  const a = activities();
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK);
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
  expect(
    HeyLifeActivityPush.parse(readHeyLifeAsk(env.db, ASK)?.latest).state.phase
  ).toEqual({
    answering: { entry: 8 },
  });
  // A new process: the token arrives and the kept state goes.
  const a = activities();
  await a.tokenStored(ACTIVITY, ASK);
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
  await a.tokenStored(PHONE);
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK);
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
  await a.tokenStored(ACTIVITY, ASK);
  await a.tokenStored(OTHER_ACTIVITY, ASK);
  await a.told(WAKE.start, { answering: { entry: 2 } }, "Call the plumber");
  expect(pushed().toSorted()).toEqual([
    "update:answering@bb",
    "update:answering@dd",
  ]);
  sent = [];
  const twoPhones: Pusher = (token, push) => {
    sent.push({ push, token });
    return Promise.resolve(
      token === OTHER_ACTIVITY
        ? { body: '{"reason":"Unregistered"}', status: 410 }
        : { body: "", status: 200 }
    );
  };
  const b = heyLifeActivities(env.db, twoPhones, { now: () => WAKE.start });
  expect(
    await b.told(WAKE.start, { answered: { entry: 2, firstLine: "Booked." } })
  ).toEqual({ held: false, sent: true, taken: true });
  expect(pushed().toSorted()).toEqual(["end:answered@bb", "end:answered@dd"]);
  expect(owedTokensOf(env.db, ASK, 99)).toEqual([ACTIVITY]);
});

test("an activity token that comes before the phone's wake post still lets the wake open the ask: its start and transcribing go", async () => {
  const a = activities();
  await a.tokenStored(PHONE);
  await a.tokenStored(ACTIVITY, ASK);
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
  await a.tokenStored(ACTIVITY, ASK);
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
    await a.tokenStored(ACTIVITY, ASK);
    await a.told(WAKE.start, { answered: { entry: 6, firstLine: "Noon." } });
    expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(true);
    expect(
      await a.told(WAKE.start, { answering: { entry: 6, step: "Late" } })
    ).toEqual({ held: false, sent: false, taken: true });
    await a.tokenStored(OTHER_ACTIVITY, ASK);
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
    { apns: pusher, intelligence: null, search: null }
  );
  await s.heyLife.marked(WAKE, true, { askId: ASK, sourceId: SOURCE });
  const app = createApp(s);
  const put = await app.request("/notifications/live-activity-token", {
    body: JSON.stringify({ askId: ASK, token: ACTIVITY }),
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "application/json",
    },
    method: "PUT",
  });
  expect(put.status).toBe(200);
  const tell = async () => {
    const res = await app.request("/notifications/hey-life", {
      body: JSON.stringify({
        phase: { answered: { entry: 9, firstLine: "Yes." } },
        wakeStart: new Date(WAKE.start).toISOString(),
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

test("newer continuation entry reopens the ask and an older entry can never overwrite or remotely end a newer entry", async () => {
  const a = activities();
  await mark(a, WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK);
  // Entry 1 finishes and ends.
  await a.told(
    WAKE.start,
    { answered: { entry: 10, firstLine: "Flight at 9." } },
    "check my flight"
  );
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(true);
  // Continuation Entry 11 arrives for the same root wake: reopens ask and pushes Entry 11!
  await a.told(
    WAKE.start,
    { answering: { entry: 11, step: "Checking hotels" } },
    "also check the hotel"
  );
  expect(readHeyLifeAsk(env.db, ASK)?.isOver).toBe(false);
  // Stale retry/end for older Entry 10 is ignored and never kills Entry 11!
  expect(
    await a.told(WAKE.start, {
      answered: { entry: 10, firstLine: "Flight at 9." },
    })
  ).toEqual({ held: false, sent: false, taken: true });
  // Entry 11 finishes cleanly.
  await a.told(
    WAKE.start,
    { answered: { entry: 11, firstLine: "Hotel confirmed." } },
    "also check the hotel"
  );
  expect(pushed()).toEqual([
    "end:answered@bb",
    "update:answering@bb",
    "end:answered@bb",
  ]);
  const last = sent.at(-1)?.push;
  expect(last?.kind === "heyLife.activity" && last.state.asked).toBe(
    "also check the hotel"
  );
});
