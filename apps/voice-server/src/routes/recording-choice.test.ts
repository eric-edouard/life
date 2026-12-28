import { afterAll, beforeEach, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { recordingChoices } from "@voice/db/schema";

import { createApp } from "../app";
import { services } from "../services";
import {
  keepsLess,
  keepsOnlySomeVoices,
  loadRecordingChoices,
  stretchesKeptLess,
} from "../store/index";
import { testConfig, testDb } from "../test-support/testing";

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
  expect(await kept.json()).toEqual({ choice: null });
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

test("a clock that ran ahead or back never puts choices out of order or in the future", async () => {
  const before = Date.now();
  await put(1, "my_conversations", "words", before + 3_600_000);
  const first = rows()[0]?.at.getTime() ?? 0;
  expect(first).toBeLessThanOrEqual(Date.now());
  await put(2, "everyone", "words", T0);
  expect(rows()[1]?.at.getTime()).toBe(first);
});

test("the phone's own token never sets it: only Life's settings gate does", async () => {
  const refused = await put(1, "everyone", "words", T0, "device-test");
  expect(refused.status).toBe(403);
  expect(rows()).toEqual([]);
});
