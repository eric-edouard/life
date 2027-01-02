import { describe, expect, it } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { events, ownerVoice, people } from "@voice/db/schema";
import { eq } from "drizzle-orm";

import {
  fakeMai,
  fakeSpeechService,
  OWNER_TOKEN,
  pendantOgg,
  speechServices,
  spokenWord,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { addQuietRange, setSwitches } from "../store/index";

const SECONDS = 3;
const FROM = "2026-01-05T10:00:00.000Z";
const TO = "2026-01-05T10:00:03.000Z";
const READER_TOKEN = "reader-test-token";
const WIRE = `${import.meta.dir}/../../../../fixtures/wire`;
// The fake speech service's voice: axis 5 of 192 (`fakeSpeechService().cut`).
const HIS_VOICE = Array.from({ length: 192 }, (_, i) => (i === 5 ? 1 : 0));

const enrolHim = (env: ReturnType<typeof testDb>): void => {
  env.db
    .insert(people)
    .values({
      id: "00000000-0000-4000-8000-000000000012",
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
      personId: "00000000-0000-4000-8000-000000000012",
    })
    .run();
};

const postWake = async (
  services: ReturnType<typeof speechServices>
): Promise<unknown> => {
  const res = await createApp(services).request("/sources/pendant-1/wakes", {
    body: JSON.stringify({ end: TO, start: FROM }),
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "application/json",
    },
    method: "POST",
  });
  expect(res.status).toBe(200);
  return await res.json();
};

/** Waits (briefly) for `count` warm-ups to be logged, and gives what they logged. */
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
  const mai = fakeMai();
  const speech = fakeSpeechService();
  speech.heard = {
    durationSeconds: SECONDS,
    models: {},
    turns: [
      { end: SECONDS, language: "en", scores: null, speaker: "0", start: 0 },
    ],
    words: ["Hey", "Life", "book", "a", "table"].map((w, i) =>
      spokenWord(i * 0.5, w)
    ),
  };
  setSwitches(env.db, { heyLife: true });
  try {
    await run(
      env,
      speech,
      speechServices(mai, speech, env.db, {
        READ_TOKEN_HASH: sha256Hex(READER_TOKEN),
      })
    );
  } finally {
    await mai.server.stop(true);
    await speech.server.stop(true);
  }
};

const postVerified = (
  services: ReturnType<typeof speechServices>,
  { partlyUnconfirmed = false, to = TO, token = OWNER_TOKEN } = {}
): Promise<Response> =>
  Promise.resolve(
    createApp(services).request(
      `/dictation/hey-life/verified?from=${FROM}&to=${to}${partlyUnconfirmed ? "&partlyUnconfirmed=1" : ""}`,
      {
        body: new Blob([pendantOgg(SECONDS).slice()]),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "audio/ogg",
        },
        method: "POST",
      }
    )
  );

describe("Hey Life verified words: the route", (): void => {
  it("gives his words when every turn is his and none from a voice not his (the phone decodes both answers)", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      enrolHim(env);
      const res = await postVerified(services);
      expect(res.status).toBe(200);
      const body: unknown = await res.json();
      expect(body).toStrictEqual({ text: "Hey Life book a table" });
      expect(speech.rangePriorities).toStrictEqual(["interactive"]);
      const file = Bun.file(`${WIRE}/hey-life-verified.json`);
      speech.cut = ([from, to]) => ({
        durationSeconds: to - from,
        embedding: Array.from({ length: 192 }, (_, i) => (i === 9 ? 1 : 0)),
      });
      const refused: unknown = await (await postVerified(services)).json();
      expect(refused).toStrictEqual({ text: null, why: "not_his" });
      if (process.env.WRITE_WIRE === "1") {
        await Bun.write(
          file,
          `${JSON.stringify({ refused, verified: body }, null, 2)}\n`
        );
      }
      const actual: unknown = { refused, verified: body };
      const fixture: unknown = await file.json();
      expect(actual).toEqual(fixture);
    });
  });

  it("gives no words without his voice profile, and keeps nothing", async (): Promise<void> => {
    await world(async (_, __, services): Promise<void> => {
      const res = await postVerified(services);
      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({ text: null, why: "no_profile" });
      expect(res.headers.get("Cache-Control")).toContain("no-store");
    });
  });

  it("is refused while Hey Life is off", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      setSwitches(env.db, { heyLife: false });
      const res = await postVerified(services);
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ error: "transcription_off" });
      expect(speech.blocks).toBe(0);
    });
  });

  it("holds audio a dictation to the Mac touches", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      addQuietRange(env.db, {
        endedAt: "2026-01-05T10:00:02.000Z",
        id: "q1",
        source: "com.example.dictation",
        startedAt: "2026-01-05T10:00:01.000Z",
      });
      const res = await postVerified(services);
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ error: "held" });
      expect(speech.blocks).toBe(0);
    });
  });

  it("holds audio longer than the stretch it names", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      const res = await postVerified(services, {
        to: "2026-01-05T10:00:01.000Z",
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ error: "held" });
      expect(speech.blocks).toBe(0);
    });
  });

  it("allows dictation ending before the retained window (stripping preamble) and holds dictation overlapping the retained preamble", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      enrolHim(env);
      speech.heard = {
        durationSeconds: SECONDS,
        models: {},
        turns: [
          {
            end: SECONDS,
            language: "en",
            scores: null,
            speaker: "0",
            start: 0,
          },
        ],
        words: ["so", "Hey", "Life", "book", "a", "table"].map((w, i) =>
          spokenWord(i * 0.4, w)
        ),
      };
      // Ended before `from - SPAN_SLACK_MS` (09:59:59.000Z): does not touch retained audio.
      addQuietRange(env.db, {
        endedAt: "2026-01-05T09:59:58.500Z",
        id: "q-before",
        source: "com.example.dictation",
        startedAt: "2026-01-05T09:59:55.000Z",
      });
      const ok = await postVerified(services);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toStrictEqual({ text: "Hey Life book a table" });

      // Overlaps the retained preamble window (`from - SPAN_SLACK_MS`..`to`): held before any speech call.
      addQuietRange(env.db, {
        endedAt: "2026-01-05T10:00:00.200Z",
        id: "q-overlap",
        source: "com.example.dictation",
        startedAt: "2026-01-05T09:59:59.500Z",
      });
      const blocksBefore = speech.blocks;
      const held = await postVerified(services);
      expect(held.status).toBe(503);
      expect(await held.json()).toMatchObject({ error: "held" });
      expect(speech.blocks).toBe(blocksBefore);
    });
  });

  it("loads the voice check's models at an accepted wake, never holding its answer", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      const loading = Promise.withResolvers<void>();
      speech.meanwhile = () => loading.promise;
      expect(await postWake(services)).toStrictEqual({ accepted: true });
      expect(await warmedEvents(env, 0)).toHaveLength(0);
      loading.resolve();
      expect(await warmedEvents(env, 1)).toHaveLength(1);
      expect(speech.warms).toBe(1);
      // No audio was heard for it.
      expect(speech.blocks).toBe(0);
    });
  });

  it("accepts the wake when the warm-up fails, and warms nothing for a refused one", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      speech.failing = true;
      expect(await postWake(services)).toStrictEqual({ accepted: true });
      const [failed] = await warmedEvents(env, 1);
      expect(failed?.fields).toMatchObject({ error: "identity_unavailable" });
      setSwitches(env.db, { heyLife: false });
      expect(await postWake(services)).toStrictEqual({ accepted: false });
      await Bun.sleep(50);
      expect(speech.warms).toBe(1);
    });
  });

  it("requires a hold-capable phone for an owner wake heard as a sound-alike", async () => {
    await world(async (env, speech, services) => {
      enrolHim(env);
      speech.heard.words = ["Hey,", "like,", "when", "is", "lunch?"].map(
        (word, i) => spokenWord(i * 0.5, word)
      );
      expect(await (await postVerified(services)).json()).toEqual({
        text: null,
        why: "unsure_voice",
      });
      const response = await postVerified(services, {
        partlyUnconfirmed: true,
      });
      expect(await response.json()).toEqual({
        isPartlyUnconfirmed: true,
        text: "Hey, Life, when is lunch?",
      });
    });
  });

  it("refuses partly-unconfirmed words unless the client opts in with partlyUnconfirmed=1", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      enrolHim(env);
      speech.heard = {
        durationSeconds: SECONDS,
        models: {},
        turns: [
          { end: 1.6, language: "en", scores: null, speaker: "0", start: 0 },
          { end: 2.9, language: "en", scores: null, speaker: "1", start: 2 },
        ],
        words: [
          spokenWord(0.1, "Hey"),
          spokenWord(0.4, "Life"),
          spokenWord(0.8, "text"),
          spokenWord(1.2, "Ben"),
          spokenWord(2.2, "hello"),
        ],
      };
      const oldClient = await postVerified(services);
      expect(oldClient.status).toBe(200);
      expect(await oldClient.json()).toStrictEqual({
        text: null,
        why: "unsure_voice",
      });
      const newClient = await postVerified(services, {
        partlyUnconfirmed: true,
      });
      expect(newClient.status).toBe(200);
      expect(await newClient.json()).toStrictEqual({
        isPartlyUnconfirmed: true,
        text: "Hey Life text Ben hello",
      });
    });
  });

  it("refuses a reader's token: only his device asks", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      const res = await postVerified(services, { token: READER_TOKEN });
      expect([401, 403]).toContain(res.status);
      expect(speech.blocks).toBe(0);
    });
  });
});
