import { afterAll, beforeEach, expect, test } from "bun:test";

import type { Pusher } from "@life/push-relay/apns-request";
import { activityIdOf } from "@life/push-relay/apns-request";
import type { RelayPush } from "@life/push-relay/push";

import { listEvents, listStartTokens, readHeyLifeAsk } from "../store/index";
import { testDb } from "../test-support/testing";
import { heyLifeActivities } from "./hey-life-activity";

// Made-up tokens and instants.
const PHONE = "aa".repeat(32);
const OTHER_PHONE = "cc".repeat(32);
const ACTIVITY = "bb".repeat(32);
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
const activities = () =>
  heyLifeActivities(env.db, pusher, () => WAKE.start + 1500);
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
  await a.marked(WAKE, false, ASK);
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
  await a.marked(WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK);
  const joined = { end: WAKE.start + 9000, start: WAKE.start + 7000 };
  await a.marked(joined, false, ASK);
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
  await a.marked(WAKE, true, ASK);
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
  await activities().marked(WAKE, true, ASK);
  await activities().told(
    WAKE.start,
    { answering: { entry: 8 } },
    "Book a table"
  );
  expect(readHeyLifeAsk(env.db, ASK)?.latest?.state.phase).toEqual({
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
  await a.marked(WAKE, true, ASK);
  await a.tokenStored(ACTIVITY, ASK);
  answer = { body: '{"reason":"ExpiredToken"}', status: 410 };
  expect(await a.told(WAKE.start, { answered: { entry: 3 } })).toMatchObject({
    taken: true,
  });
  expect(readHeyLifeAsk(env.db, ASK)?.token).toBeNull();
  await a.marked(
    { end: WAKE.end + 600_000, start: WAKE.start + 600_000 },
    false
  );
  expect(listStartTokens(env.db)).toEqual([]);
});
