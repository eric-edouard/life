import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { heartbeats, sources } from "@voice/db/schema";

import { testDb } from "../../test-support/testing";
import { phoneNudger } from "../push/apns";
import { storePushToken } from "../store/housekeeping/push-tokens";
import { setSwitches } from "../store/housekeeping/switches";
import { askForUploads } from "./latency";

let env: Awaited<ReturnType<typeof testDb>>;
beforeAll(() => {
  env = testDb();
});
afterAll(() => env.drop());
beforeEach(() => env.reset());

const T0 = Date.parse("2026-10-12T10:00:00Z");
const SOURCE = "pendant-1";

const seedHeartbeat = (
  recording: {
    lastKnown?: "recording" | "not_recording" | "listening" | "unknown";
    state: "unknown" | "recording" | "paused";
  },
  observedAt: Date
) => {
  const id = randomUUID();
  const observedIso = observedAt.toISOString();
  return env.db
    .insert(heartbeats)
    .values({
      body: {
        build: {
          appBuild: "1",
          appVersion: "1.0",
          device: "iPhone17,1",
          os: "iOS 27",
        },
        connection: { since: observedIso, state: "ready" },
        id,
        incidents: [],
        observedAt: observedIso,
        pendant: {},
        phone: { lowPowerMode: false },
        reason: "periodic",
        recording,
        sync: "caught_up",
        wakes: { bytes24h: 0, duplicates24h: 0, last24h: 0, pagesSaved24h: 0 },
      },
      id,
      observedAt,
      reason: "periodic",
      receivedAt: new Date(),
    })
    .run();
};

test("the phone is asked for its blocks while the Pendant records and heard-through lags 5 minutes", async () => {
  const asked: unknown[] = [];
  const nudge = (ready: string, fields?: Record<string, unknown>) => {
    asked.push({ ready, ...fields });
    return Promise.resolve();
  };
  const now = new Date(T0);
  let beats = 0;
  const heartbeat = (
    state: "unknown" | "recording" | "paused",
    lastKnown?: "recording" | "not_recording" | "listening" | "unknown"
  ) => {
    beats += 1;
    // Each one later than the last: the latest is read by its time.
    return seedHeartbeat(
      lastKnown === undefined ? { state } : { lastKnown, state },
      new Date(T0 + beats)
    );
  };
  // Before the handover there is no heard-through: nothing to ask.
  heartbeat("recording");
  expect(await askForUploads(env.db, nudge, now)).toBe(false);
  env.db
    .insert(sources)
    .values({
      heardThrough: new Date(T0 - 4 * 60_000),
      id: SOURCE,
    })
    .run();
  expect(await askForUploads(env.db, nudge, now)).toBe(false);
  env.db
    .update(sources)
    .set({ heardThrough: new Date(T0 - 6 * 60_000) })
    .run();
  expect(await askForUploads(env.db, nudge, now)).toBe(true);
  expect(asked).toEqual([{ behindSeconds: 360, ready: "upload" }]);
  // The link lost: the Pendant still records to its flash, by its last confirmed state.
  heartbeat("unknown", "recording");
  expect(await askForUploads(env.db, nudge, now)).toBe(true);
  // The last confirmed state wins over the current one.
  heartbeat("recording", "not_recording");
  expect(await askForUploads(env.db, nudge, now)).toBe(false);
  // The Pendant paused: the phone has nothing to send.
  heartbeat("paused", "not_recording");
  expect(await askForUploads(env.db, nudge, now)).toBe(false);
  expect(asked).toHaveLength(2);
});

test("the owner is asked to open the app once per episode, at his delay", async () => {
  const alerts: unknown[] = [];
  const nudge = phoneNudger(env.db, (_token, push) => {
    if (push.kind === "voice.waiting") {
      alerts.push(push);
    }
    return Promise.resolve({ body: "", status: 200 });
  });
  storePushToken(env.db, "ab".repeat(80));
  seedHeartbeat({ state: "recording" }, new Date(T0));
  // A tick `at` minutes in, with the Pendant heard through `heard` minutes in; returns the alerts so far.
  const tick = async (at: number, heard: number, delay = 15) => {
    setSwitches(env.db, { openAppAfterMinutes: delay });
    env.db
      .insert(sources)
      .values({ heardThrough: new Date(T0 + heard * 60_000), id: SOURCE })
      .onConflictDoUpdate({
        set: { heardThrough: new Date(T0 + heard * 60_000) },
        target: sources.id,
      })
      .run();
    await askForUploads(env.db, nudge, new Date(T0 + at * 60_000));
    return alerts.length;
  };
  expect(await tick(0, -14)).toBe(0);
  expect(await tick(0, -16)).toBe(1);
  expect(alerts[0]).toEqual({ kind: "voice.waiting" });
  // Still behind at the next ticks: the same episode.
  expect(await tick(5, -16)).toBe(1);
  expect(await tick(10, -16)).toBe(1);
  // Caught up, then behind again: a new episode.
  expect(await tick(30, 25)).toBe(1);
  expect(await tick(42, 25)).toBe(2);
  // Off: never.
  expect(await tick(200, 25, 0)).toBe(2);
  // A delay under 5 minutes: the tick that first finds it behind alerts, even 9 minutes behind.
  expect(await tick(300, 296, 2)).toBe(2);
  expect(await tick(305, 296, 2)).toBe(3);
  expect(await tick(310, 296, 2)).toBe(3);
  // Not recording: nothing.
  seedHeartbeat({ state: "paused" }, new Date(T0 + 400 * 60_000));
  expect(await tick(400, 25)).toBe(3);
  setSwitches(env.db, { openAppAfterMinutes: 15 });
});
