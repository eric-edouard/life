import { describe, expect, it } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { events, ownerVoice, people, recordingChoices } from "@voice/db/schema";
import { eq } from "drizzle-orm";

import { createApp } from "../app";
import {
  addQuietRange,
  loadRecordingChoices,
  setSwitches,
} from "../store/index";
import {
  fakeMai,
  fakeSpeechService,
  OWNER_TOKEN,
  pendantOgg,
  speechServices,
  spokenWord,
  testDb,
} from "../test-support/testing";

const SECONDS = 6;
const FROM = "2026-01-05T10:00:00.000Z";
const TO = "2026-01-05T10:00:06.000Z";
const READER_TOKEN = "reader-test-token";
const HIS_VOICE = Array.from({ length: 192 }, (_, i) => (i === 5 ? 1 : 0));
const OTHER_VOICE = Array.from({ length: 192 }, (_, i) => (i === 9 ? 1 : 0));

const enrolHim = (env: ReturnType<typeof testDb>): void => {
  env.db
    .insert(people)
    .values({
      id: "00000000-0000-4000-8000-000000000022",
      isOwner: true,
      name: "Dave",
    })
    .run();
  env.db
    .insert(ownerVoice)
    .values({
      durationSeconds: 8,
      embedding: HIS_VOICE,
      modelId: "test/ecapa",
      modelRevision: "r1",
      personId: "00000000-0000-4000-8000-000000000022",
    })
    .run();
};

const warmedEvents = async (
  { db }: ReturnType<typeof testDb>,
  count: number
) => {
  const read = () =>
    db.select().from(events).where(eq(events.name, "hey_life.warmed")).all();
  for (let i = 0; i < 400 && read().length < count; i += 1) {
    await Bun.sleep(5);
  }
  return read();
};

const world = async (
  run: (
    env: ReturnType<typeof testDb>,
    speech: ReturnType<typeof fakeSpeechService>,
    services: ReturnType<typeof speechServices>
  ) => Promise<void>
): Promise<void> => {
  const env = testDb();
  loadRecordingChoices(env.db);
  const mai = fakeMai();
  const speech = fakeSpeechService();
  speech.heard = {
    durationSeconds: SECONDS,
    models: {},
    turns: [
      { end: 3, language: "en", scores: null, speaker: "0", start: 0 },
      { end: 6, language: "en", scores: null, speaker: "1", start: 3.2 },
    ],
    words: [
      spokenWord(0.2, "book"),
      spokenWord(0.8, "dinner"),
      spokenWord(3.5, "at"),
      spokenWord(4, "eight"),
    ],
  };
  speech.cut = ([start, end]) => ({
    durationSeconds: end - start,
    embedding: start < 3 ? HIS_VOICE : OTHER_VOICE,
  });
  setSwitches(env.db, { heyLife: false, transcription: true });
  try {
    await run(
      env,
      speech,
      speechServices(mai, speech, env.db, {
        IDENTITY_URL: `http://127.0.0.1:${speech.server.port}`,
        READ_TOKEN_HASH: sha256Hex(READER_TOKEN),
      })
    );
  } finally {
    env.db.delete(recordingChoices).run();
    loadRecordingChoices(env.db);
    await mai.server.stop(true);
    await speech.server.stop(true);
  }
};

const postPress = (
  services: ReturnType<typeof speechServices>,
  {
    body = pendantOgg(SECONDS),
    from = FROM,
    to = TO,
    token = OWNER_TOKEN,
  }: {
    body?: Uint8Array;
    from?: string;
    to?: string;
    token?: string;
  } = {}
): Promise<Response> =>
  Promise.resolve(
    createApp(services).request(`/dictation/press?from=${from}&to=${to}`, {
      body: new Blob([body.slice()]),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "audio/ogg",
      },
      method: "POST",
    })
  );

describe("POST /dictation/press", (): void => {
  it("returns time-ordered owner and other turns even when Hey Life is off, and logs no words", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      enrolHim(env);
      const res = await postPress(services);
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toContain("no-store");
      expect(await res.json()).toStrictEqual({
        turns: [
          { text: "book dinner", who: "owner" },
          { text: "at eight", who: "other" },
        ],
      });
      expect(speech.priorities).toStrictEqual(["interactive"]);
      expect(speech.rangePriorities).toStrictEqual(["interactive"]);
      const logged = env.db
        .select()
        .from(events)
        .where(eq(events.name, "press.heard"))
        .all();
      expect(logged).toHaveLength(1);
      expect(JSON.stringify(logged)).not.toContain("dinner");
      expect(JSON.stringify(logged)).not.toContain("eight");
    });
  });

  it("returns unsure when no owner profile is enrolled and empty turns on silence", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      const noProfile = await postPress(services);
      expect(noProfile.status).toBe(200);
      expect(await noProfile.json()).toStrictEqual({
        turns: [{ text: "book dinner at eight", who: "unsure" }],
      });

      speech.heard = {
        durationSeconds: SECONDS,
        models: {},
        turns: [],
        words: [],
      };
      const silent = await postPress(services);
      expect(silent.status).toBe(200);
      expect(await silent.json()).toStrictEqual({ turns: [] });
    });
  });

  it("refuses when transcription is off, and holds on quiet range before or during transcribing", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      setSwitches(env.db, { transcription: false });
      const off = await postPress(services);
      expect(off.status).toBe(503);
      expect(await off.json()).toMatchObject({ error: "transcription_off" });
      expect(speech.blocks).toBe(0);

      setSwitches(env.db, { transcription: true });
      speech.meanwhile = () => {
        addQuietRange(env.db, {
          endedAt: TO,
          id: "q-mid",
          source: "com.example.dictation",
          startedAt: FROM,
        });
        return Promise.resolve();
      };
      const mid = await postPress(services);
      expect(mid.status).toBe(503);
      expect(await mid.json()).toMatchObject({ error: "held" });

      const blocksBefore = speech.blocks;
      const before = await postPress(services);
      expect(before.status).toBe(503);
      expect(await before.json()).toMatchObject({ error: "held" });
      expect(speech.blocks).toBe(blocksBefore);
    });
  });

  it("drops disallowed turns when a recording choice keeps others out", async (): Promise<void> => {
    await world(async (env, _, services): Promise<void> => {
      enrolHim(env);
      env.db
        .insert(recordingChoices)
        .values({
          at: new Date(Date.parse(FROM) - 60_000),
          audio: "audio_and_words",
          revision: 1,
          voices: "people_who_agreed",
        })
        .run();
      loadRecordingChoices(env.db);
      const res = await postPress(services);
      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({
        turns: [{ text: "book dinner", who: "owner" }],
      });
    });
  });

  it("refuses clips over 30 s (+ 1 page slack), accepts 31 s, and holds audio running past from..to", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      enrolHim(env);
      const tooLongAudio = await postPress(services, {
        body: pendantOgg(35),
        to: "2026-01-05T10:00:30.000Z",
      });
      expect(tooLongAudio.status).toBe(400);
      expect(await tooLongAudio.json()).toMatchObject({
        error: "invalid_audio",
      });

      const tooLongSpan = await postPress(services, {
        to: "2026-01-05T10:00:40.000Z",
      });
      expect(tooLongSpan.status).toBe(400);
      expect(await tooLongSpan.json()).toMatchObject({
        error: "invalid_request",
      });

      const pastSpan = await postPress(services, {
        to: "2026-01-05T10:00:02.000Z",
      });
      expect(pastSpan.status).toBe(503);
      expect(await pastSpan.json()).toMatchObject({ error: "held" });
      expect(speech.blocks).toBe(0);

      const withinSlack = await postPress(services, {
        body: pendantOgg(31),
        to: "2026-01-05T10:00:31.000Z",
      });
      expect(withinSlack.status).toBe(200);
    });
  });

  it("returns 503 identity_busy when speech service is busy or down, and refuses reader token", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      speech.busy = true;
      expect((await postPress(services)).status).toBe(503);

      speech.busy = false;
      speech.failing = true;
      const down = await postPress(services);
      expect(down.status).toBe(503);
      expect(await down.json()).toMatchObject({ error: "identity_busy" });

      const reader = await postPress(services, { token: READER_TOKEN });
      expect([401, 403]).toContain(reader.status);
    });
  });

  it("warms the speech service when POST /sources/{sourceId}/presses arrives with transcription on", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      const res = await createApp(services).request(
        "/sources/pendant-1/presses",
        {
          body: JSON.stringify({ id: "press-warm-1", pressedAt: TO }),
          headers: {
            Authorization: `Bearer ${OWNER_TOKEN}`,
            "Content-Type": "application/json",
          },
          method: "POST",
        }
      );
      expect(res.status).toBe(200);
      expect(await warmedEvents(env, 1)).toHaveLength(1);
      expect(speech.warms).toBe(1);
    });
  });
});
