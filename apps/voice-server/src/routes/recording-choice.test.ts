import { afterAll, beforeEach, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { recordingChoices } from "@voice/db/schema";
import { z } from "zod";

import { testConfig, testDb } from "../../test-support/testing";
import { createApp } from "../app";
import { loadConfig, services } from "../services";
import {
  keepsLess,
  keepsOnlySomeVoices,
  loadRecordingChoices,
  stretchesKeptLess,
} from "../store/index";

const env = testDb();
const clear = () => {
  env.db.delete(recordingChoices).run();
  loadRecordingChoices(env.db);
};
beforeEach(clear);
afterAll(() => {
  clear();
  env.drop();
});

const app = createApp(
  services(
    testConfig("http://localhost:1", {
      DEVICE_TOKEN_HASH: sha256Hex("device-test"),
      LIFE_TOKEN_HASH: sha256Hex("life-test"),
    }),
    env.db,
    { intelligence: null, search: null }
  )
);
const T0 = Date.UTC(2026, 0, 5);
const put = (
  revision: number,
  voices: string,
  audio: string,
  at = T0 + revision * 60_000,
  token = "life-test"
) =>
  app.request("/recording-choice", {
    body: JSON.stringify({
      at: new Date(at).toISOString(),
      audio,
      revision,
      voices,
    }),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    method: "PUT",
  });
const rows = () => env.db.select().from(recordingChoices).all();

test("keeping everything when nothing else was ever chosen stores nothing", async () => {
  const kept = await put(1, "everyone", "audio_and_words");
  expect(kept.status).toBe(200);
  expect(await kept.json()).toEqual({
    choice: null,
    myConversationsNeeds: "local_speech",
  });
  expect(rows()).toEqual([]);
});

test("a choice counts from when he made it, at once and after a restart", async () => {
  expect((await put(1, "my_conversations", "audio_and_words")).status).toBe(
    200
  );
  expect((await put(2, "everyone", "words")).status).toBe(200);
  expect((await put(3, "everyone", "audio_and_words")).status).toBe(200);
  const during = (minute: number) => ({
    end: T0 + minute * 60_000 + 30_000,
    start: T0 + minute * 60_000 + 20_000,
  });
  for (const reload of [false, true]) {
    if (reload) {
      loadRecordingChoices(env.db);
    }
    expect(
      [0, 1, 2, 3].map((m) => [
        keepsOnlySomeVoices(during(m)),
        keepsLess(during(m)),
      ])
    ).toEqual([
      [false, false],
      [true, true],
      [false, true],
      [false, false],
    ]);
    expect(stretchesKeptLess()).toEqual([[T0 + 60_000, T0 + 180_000]]);
  }
});

test("a late retry never undoes a newer choice, and the same one twice is one", async () => {
  await put(4, "my_conversations", "words");
  expect((await put(4, "my_conversations", "words")).status).toBe(200);
  expect((await put(4, "everyone", "words")).status).toBe(409);
  expect((await put(3, "everyone", "audio_and_words")).status).toBe(409);
  expect(rows()).toHaveLength(1);
});

test("a choice is never stamped in the future", async () => {
  await put(1, "my_conversations", "words", Date.now() + 3_600_000);
  expect(rows()[0]?.at.getTime()).toBeLessThanOrEqual(Date.now());
});

test("a choice made once a clock that ran ahead is set right counts at once", async () => {
  const hour = 3_600_000;
  const during = (at: number) => ({ end: at + 20_000, start: at + 10_000 });
  // The first is stamped an hour late.
  await put(1, "everyone", "words", T0 + hour);
  await put(2, "my_conversations", "audio_and_words", T0);
  expect(keepsOnlySomeVoices(during(T0))).toBe(true);
  expect(keepsOnlySomeVoices(during(T0 + 2 * hour))).toBe(true);
  expect(stretchesKeptLess()).toEqual([[T0, null]]);

  await put(3, "everyone", "audio_and_words", T0 + 3 * hour);
  expect(keepsLess(during(T0 + 4 * hour))).toBe(false);
  expect(stretchesKeptLess()).toEqual([[T0, T0 + 3 * hour]]);
});

test("keeping everything again ends every choice before it, also one made while the clock ran ahead", async () => {
  const hour = 3_600_000;
  await put(1, "everyone", "words", T0);
  await put(2, "my_conversations", "words", T0 + 2 * hour);
  await put(3, "everyone", "audio_and_words", T0 + hour);
  for (const at of [T0 + 1.5 * hour, T0 + 3 * hour]) {
    expect(keepsLess({ end: at + 20_000, start: at })).toBe(false);
  }
  expect(keepsLess({ end: T0 + 30_000, start: T0 + 10_000 })).toBe(true);
  // A capture time nobody knows still follows every choice ever made.
  expect(keepsOnlySomeVoices(null)).toBe(true);
  expect(stretchesKeptLess()).toEqual([[T0, T0 + hour]]);
});

test("the choice Life starts the server with reads as it was sent; an unreadable one stops the start", () => {
  const at = "2026-01-05T09:00:00.000Z";
  const choice = {
    audio: "words",
    revision: 3,
    voices: "my_conversations",
  } as const;
  const configured = z.record(z.string(), z.string()).parse(
    Object.fromEntries(
      Object.entries({
        ...testConfig("http://localhost:1"),
        LIFE_RECORDING_CHOICE: JSON.stringify({ at, ...choice }),
      }).filter(([, v]) => typeof v === "string")
    )
  );
  expect(loadConfig(configured).LIFE_RECORDING_CHOICE).toEqual({
    at: new Date(at),
    ...choice,
  });
});

test("the phone's own token never sets it: only Life's settings gate does", async () => {
  const refused = await put(1, "everyone", "words", T0, "device-test");
  expect(refused.status).toBe(403);
  expect(rows()).toEqual([]);
});
