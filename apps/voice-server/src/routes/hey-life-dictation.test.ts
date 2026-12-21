import { describe, expect, it } from "bun:test";

import { createApp } from "../app";
import { addQuietRange, setSwitches } from "../store/index";
import {
  fakeMai,
  fakeSpeechService,
  OWNER_TOKEN,
  pendantOgg,
  speechServices,
  spokenWord,
  testDb,
} from "../test-support/testing";
import {
  embedRanges,
  withDictationPriority,
} from "../transcribe/speech-service";

const SECONDS = 3;
const HTTP_OK = 200;
const HTTP_HELD = 503;
const HTTP_INVALID = 400;
const FROM = "2026-01-05T10:00:00.000Z";
const TO = "2026-01-05T10:00:03.000Z";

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
    turns: [],
    words: [spokenWord(0, "Book"), spokenWord(1, "a table")],
  };
  setSwitches(env.db, { heyLife: true });
  try {
    await run(env, speech, speechServices(mai, speech, env.db));
  } finally {
    await mai.server.stop(true);
    await speech.server.stop(true);
  }
};

const postPreview = (
  services: ReturnType<typeof speechServices>,
  mac: Partial<ReturnType<typeof speechServices>["mac"]> = {},
  to = TO
): Promise<Response> =>
  Promise.resolve(
    createApp({ ...services, mac: { ...services.mac, ...mac } }).request(
      `/dictation/hey-life?from=${FROM}&to=${to}`,
      {
        body: new Blob([pendantOgg(SECONDS).slice()]),
        headers: {
          Authorization: `Bearer ${OWNER_TOKEN}`,
          "Content-Type": "audio/ogg",
        },
        method: "POST",
      }
    )
  );

describe("Hey Life live words", (): void => {
  it("hears the pendant's words as a local preview", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      const res = await postPreview(services);
      expect(res.status).toBe(HTTP_OK);
      expect(await res.json()).toStrictEqual({ text: "Book a table" });
      expect(speech.previews).toStrictEqual([true]);
      expect(speech.priorities).toStrictEqual(["interactive"]);
    });
  });

  it("is refused while Hey Life is off", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      setSwitches(env.db, { heyLife: false });
      const res = await postPreview(services);
      expect(res.status).toBe(HTTP_HELD);
      expect(await res.json()).toMatchObject({ error: "transcription_off" });
      expect(speech.dictates).toBe(0);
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
      const res = await postPreview(services);
      expect(res.status).toBe(HTTP_HELD);
      expect(await res.json()).toMatchObject({ error: "held" });
      expect(speech.dictates).toBe(0);
    });
  });

  it("holds audio longer than the stretch it names", async (): Promise<void> => {
    // 3 s of audio stamped as 1 s: a late burst whose stamps can't bound what it holds.
    await world(async (_, speech, services): Promise<void> => {
      const res = await postPreview(services, {}, "2026-01-05T10:00:01.000Z");
      expect(res.status).toBe(HTTP_HELD);
      expect(await res.json()).toMatchObject({ error: "held" });
      expect(speech.dictates).toBe(0);
    });
  });

  it("refuses a stretch over 10 minutes", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      const res = await postPreview(services, {}, "2026-01-05T10:10:00.001Z");
      expect(res.status).toBe(HTTP_INVALID);
      expect(speech.dictates).toBe(0);
    });
  });

  it("asks the Mac for fresh proof and holds what it never vouches for", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      let asked = 0;
      const res = await postPreview(services, {
        requestProof: () => {
          asked += 1;
          return true;
        },
        vouchedThrough: () => new Date(FROM),
      });
      expect(asked).toBe(1);
      expect(res.status).toBe(HTTP_HELD);
      expect(speech.dictates).toBe(0);
    });
  });

  it("goes once the Mac's fresh proof reaches its end", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      let vouched = new Date(FROM);
      const res = await postPreview(services, {
        requestProof: () => {
          vouched = new Date(TO);
          return true;
        },
        vouchedThrough: () => vouched,
      });
      expect(res.status).toBe(HTTP_OK);
      expect(speech.dictates).toBe(1);
    });
  });
});

describe("a preview never holds the wake's own speaker check", (): void => {
  it("lets a wake's ranges through, holds ordinary ones", async (): Promise<void> => {
    await world(async (_, speech, { config }): Promise<void> => {
      const ogg = pendantOgg(SECONDS);
      const said = await withDictationPriority(async () => ({
        ordinary: await embedRanges(config, ogg, [[0, 1]], () => false),
        wake: await embedRanges(
          config,
          ogg,
          [[0, 1]],
          () => false,
          "interactive"
        ),
      }));
      expect(said.ordinary).toMatchObject({ error: "identity_busy" });
      expect(said.wake).toMatchObject({ embeddings: [expect.anything()] });
      expect(speech.rangePriorities).toStrictEqual(["interactive"]);
    });
  });
});
