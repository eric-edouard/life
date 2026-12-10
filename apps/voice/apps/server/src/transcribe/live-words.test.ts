import { afterAll, beforeAll, expect, test } from "bun:test";
import { createApp } from "../app";
import { services } from "../services";
import { setSwitches } from "../store/switches";
import {
  fakeElevenLabs,
  OWNER_TOKEN,
  testConfig,
  testDb,
} from "../test-support/testing";

const fake = fakeElevenLabs();
afterAll(() => fake.server.stop(true));

let store: ReturnType<typeof testDb>;
beforeAll(() => {
  store = testDb();
  setSwitches(store.db, { dictationHeard: "instant" });
});
afterAll(() => {
  setSwitches(store.db, { dictationHeard: "mac" });
  store.drop();
});

const ask = (overrides: Record<string, string | undefined> = {}) =>
  createApp(
    services(
      testConfig(`http://localhost:${fake.server.port}`, overrides),
      store.db,
      {
        intelligence: null,
      }
    )
  ).request("/live-words/token", {
    headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    method: "POST",
  });

test("hands the phone ElevenLabs' single-use token, asked with the Mac's key", async () => {
  fake.respond = () => Response.json({ token: "sutkn_made_up" });
  const res = await ask();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ token: "sutkn_made_up" });
  expect(fake.calls.at(-1)?.path).toBe("/v1/single-use-token/realtime_scribe");
});

test("refuses a token while dictation is heard on the Mac, asking ElevenLabs nothing", async () => {
  setSwitches(store.db, { dictationHeard: "mac" });
  const before = fake.calls.length;
  const res = await ask();
  setSwitches(store.db, { dictationHeard: "instant" });
  expect(res.status).toBe(503);
  expect(((await res.json()) as { error: string }).error).toBe(
    "transcription_off"
  );
  expect(fake.calls.length).toBe(before);
});

test("refuses a token when transcription is off or transcriber is local with a speech service set", async () => {
  const before = fake.calls.length;
  setSwitches(store.db, { dictationHeard: "instant", transcription: false });
  try {
    const off = await ask();
    expect(off.status).toBe(503);
    expect(((await off.json()) as { error: string }).error).toBe(
      "transcription_off"
    );
  } finally {
    setSwitches(store.db, { transcription: true });
  }
  setSwitches(store.db, { dictationHeard: "instant", transcriber: "local" });
  try {
    const localWithSpeech = await ask({
      IDENTITY_SECRET: "0123456789abcdef",
      IDENTITY_URL: "http://localhost:9999",
    });
    expect(localWithSpeech.status).toBe(503);
    expect(((await localWithSpeech.json()) as { error: string }).error).toBe(
      "transcription_off"
    );
    expect(fake.calls.length).toBe(before);
    // Without a speech service configured, local falls back to Scribe per switch policy.
    fake.respond = () => Response.json({ token: "sutkn_no_speech" });
    const noSpeech = await ask();
    expect(noSpeech.status).toBe(200);
  } finally {
    setSwitches(store.db, { transcriber: "scribe" });
  }
});

test("a refusal from ElevenLabs is a 502, never a token", async () => {
  fake.respond = () => new Response("no", { status: 401 });
  expect((await ask()).status).toBe(502);
});

test("needs the device token", async () => {
  const app = createApp(
    services(testConfig("http://localhost:1"), store.db, { intelligence: null })
  );
  expect(
    (await app.request("/live-words/token", { method: "POST" })).status
  ).toBe(401);
});
