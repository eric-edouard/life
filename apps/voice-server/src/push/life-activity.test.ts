import { afterAll, beforeEach, expect, setSystemTime, test } from "bun:test";

import type { Pusher } from "@life/push-relay/apns-request";
import type { LifeActivityPush, RelayPush } from "@life/push-relay/push";

import { ActivityAskId } from "../routes/common";
import {
  pendingHeyLifeAskIds,
  pruneHeyLifeAsks,
  readHeyLifeAsk,
} from "../store/index";
import { testDb } from "../test-support/testing";
import { heyLifeActivities } from "./hey-life-activity";
import type { ClientPairStatus } from "./life-activity";

// An ask typed in the app, on the Live Activity. Made-up tokens, ids and instants.
const ASK = "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f";
const ACTIVITY = "bb".repeat(32);
const ASKED_AT = 1_798_000_000_000;
const env = testDb();
afterAll(env.drop);

let sent: LifeActivityPush[] = [];
let answer = { body: "", status: 200 };
let paired: ClientPairStatus = "paired";
const pusher: Pusher = (_token, push: RelayPush) => {
  if (push.kind === "liveActivity") {
    sent.push(push);
  }
  return Promise.resolve(answer);
};
const activities = (retryMs: number[] = []) =>
  heyLifeActivities(env.db, pusher, {
    isClientPaired: () => Promise.resolve(paired),
    now: () => ASKED_AT + 60_000,
    retryMs,
  });
const thinking = {
  asked: "Book the bike in",
  isEnd: false,
  phase: { answering: { entry: 4, step: "Checking your calendar" } },
};
const answered = {
  isEnd: true,
  phase: { answered: { entry: 4, firstLine: "Booked." } },
};

beforeEach(() => {
  env.reset();
  sent = [];
  answer = { body: "", status: 200 };
  paired = "paired";
});

test("a typed ask's state waits on this computer for its token, then each goes by the phone's own id", async () => {
  const a = activities();
  expect(await a.toldTyped(ASK, ASKED_AT, thinking)).toMatchObject({
    held: true,
    taken: true,
  });
  expect(sent).toEqual([]);
  await a.tokenStored(ACTIVITY, ASK, "phone-a");
  await a.toldTyped(ASK, ASKED_AT, answered);
  expect(sent.map((p) => [p.event, p.priority, p.state.id])).toEqual([
    ["update", 10, ASK],
    ["end", 10, ASK],
  ]);
  expect(sent[0]?.state.lead).toEqual({
    asked: { state: { asked: "Book the bike in", phase: thinking.phase } },
  });
  // Ended for good: nothing reopens it.
  await a.toldTyped(ASK, ASKED_AT, thinking);
  expect(sent).toHaveLength(2);
});

test("an answered typed ask Life holds open never ends by itself, over a sweep and a restart", async () => {
  const a = activities();
  await a.tokenStored(ACTIVITY, ASK, "phone-a");
  await a.toldTyped(ASK, ASKED_AT, { ...answered, isEnd: false });
  await activities().finalizeDue();
  expect(sent.map((p) => p.event)).toEqual(["update"]);
  expect(pendingHeyLifeAskIds(env.db)).toEqual([ASK]);
});

test("a revoked phone gets no word of a typed ask, and Life hears of one Apple couldn't take", async () => {
  const a = activities();
  await a.tokenStored(ACTIVITY, ASK, "phone-a");
  answer = { body: '{"reason":"TooManyRequests"}', status: 429 };
  expect((await a.toldTyped(ASK, ASKED_AT, answered)).taken).toBe(false);
  answer = { body: "", status: 200 };
  expect((await a.toldTyped(ASK, ASKED_AT, answered)).sent).toBe(true);
  sent = [];
  const other = "1c8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f";
  await a.tokenStored("cc".repeat(32), other, "phone-b");
  paired = "revoked";
  await a.toldTyped(other, ASKED_AT, thinking);
  expect(sent).toEqual([]);
});

test("a deleted ask's activity goes at once with none of its words, and none stay here", async () => {
  const a = activities();
  await a.tokenStored(ACTIVITY, ASK, "phone-a");
  await a.toldTyped(ASK, ASKED_AT, thinking);
  await a.toldTyped(ASK, ASKED_AT, {
    isDeleted: true,
    isEnd: true,
    phase: { answered: { entry: 4 } },
  });
  expect(sent.at(-1)).toMatchObject({ event: "end", stays: 0 });
  expect(JSON.stringify(sent.at(-1))).not.toContain("bike");
  expect(JSON.stringify(readHeyLifeAsk(env.db, ASK))).not.toContain("bike");
});

test("an ended ask no phone ever showed keeps its words 15 minutes, not a day", async () => {
  await activities().toldTyped(ASK, ASKED_AT, answered);
  try {
    setSystemTime(new Date(Date.now() + 16 * 60_000));
    pruneHeyLifeAsks(env.db);
    expect(readHeyLifeAsk(env.db, ASK)?.latest ?? null).toBeNull();
  } finally {
    setSystemTime();
  }
});

test("a phone's ask id matches Life's row whatever its case: Swift writes a UUID in capitals", () => {
  expect(ActivityAskId.parse("0B8F6A52-5D0E-4C1A-9E1F-1C3A2B4D5E6F")).toBe(
    "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f"
  );
});
