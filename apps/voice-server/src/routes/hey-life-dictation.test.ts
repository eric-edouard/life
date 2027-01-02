import { describe, expect, it } from "bun:test";

import { z } from "zod";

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

/** The live words' answer, each word as it was heard. */
const Preview = z.object({
  text: z.string(),
  words: z.array(z.looseObject({ text: z.string() })),
});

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
    words: [
      spokenWord(0, "Hey"),
      spokenWord(0.3, "Life,"),
      spokenWord(0.8, "book"),
      spokenWord(1.2, "a table"),
    ],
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
  {
    continuation = false,
    from = FROM,
    seconds = SECONDS,
    to = TO,
  }: {
    continuation?: boolean;
    from?: string;
    seconds?: number;
    to?: string;
  } = {}
): Promise<Response> =>
  Promise.resolve(
    createApp(services).request(
      `/dictation/hey-life?from=${from}&to=${to}${continuation ? "&continuation=1" : ""}`,
      {
        body: new Blob([pendantOgg(seconds).slice()]),
        headers: {
          Authorization: `Bearer ${OWNER_TOKEN}`,
          "Content-Type": "audio/ogg",
        },
        method: "POST",
      }
    )
  );

describe("Hey Life live words", (): void => {
  it("hears the pendant's words anchored at the matched greeting as a local preview", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      const res = await postPreview(services);
      expect(res.status).toBe(HTTP_OK);
      expect(await res.json()).toStrictEqual({
        text: "Hey Life, book a table",
        words: speech.heard.words,
      });
      expect(speech.previews).toStrictEqual([true]);
      // The pendant's words: heard whole each time, nothing of them kept for a next request.
      expect(speech.resumables).toStrictEqual([false]);
      expect(speech.priorities).toStrictEqual(["interactive"]);
    });
  });

  it("strips owner and guest preambles before the matched greeting and keeps later follow-up sentences", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      // Owner preamble before the matched greeting + follow-up sentence after it.
      speech.heard = {
        durationSeconds: SECONDS,
        models: {},
        turns: [],
        words: [
          spokenWord(0, "Sure,"),
          spokenWord(0.2, "see you at five."),
          spokenWord(0.6, "Hey"),
          spokenWord(0.8, "Life,"),
          spokenWord(1.1, "check my calendar."),
          spokenWord(1.8, "Also remind me to buy milk."),
        ],
      };
      const ownerRes = await postPreview(services);
      expect(ownerRes.status).toBe(HTTP_OK);
      expect(await ownerRes.json()).toStrictEqual({
        text: "Hey Life, check my calendar. Also remind me to buy milk.",
        words: speech.heard.words.slice(2),
      });

      // Guest preamble containing a misheard "hey live" before the real "Hey Life".
      speech.heard = {
        durationSeconds: SECONDS,
        models: {},
        turns: [],
        words: [
          spokenWord(0, "Watch that hey live stream."),
          spokenWord(0.7, "Hey"),
          spokenWord(0.9, "Life,"),
          spokenWord(1.2, "what time is it?"),
        ],
      };
      const guestRes = await postPreview(services);
      expect(guestRes.status).toBe(HTTP_OK);
      expect(await guestRes.json()).toStrictEqual({
        text: "Hey Life, what time is it?",
        words: speech.heard.words.slice(1),
      });
    });
  });

  it("times exactly the words it returns: a greeting inside a heard piece keeps only its part, blank pieces are left out", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      const greeting = spokenWord(0.1, " See you. Hey Life,");
      const book = spokenWord(0.8, "book");
      const table = spokenWord(1.2, "a table ");
      speech.heard = {
        durationSeconds: SECONDS,
        models: {},
        turns: [],
        words: [spokenWord(0, " "), greeting, book, spokenWord(1.1, ""), table],
      };
      const later = [book, { ...table, text: "a table" }];
      const anchored = Preview.parse(
        await (await postPreview(services)).json()
      );
      expect(anchored.words).toStrictEqual([
        { ...greeting, text: "Hey Life," },
        ...later,
      ]);
      const whole = Preview.parse(
        await (await postPreview(services, { continuation: true })).json()
      );
      expect(whole.words).toStrictEqual([
        { ...greeting, text: "See you. Hey Life," },
        ...later,
      ]);
      for (const { text, words } of [anchored, whole]) {
        expect(words.map((w) => w.text).join(" ")).toBe(
          text.replaceAll(/\s+/gu, " ")
        );
      }
    });
  });

  it("withholds unanchored prefixes on clipped, absent, misheard, or bare greetings", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      const cases = [
        // Clipped greeting ("Hey" cut off) with guest/owner preamble.
        [
          spokenWord(0, "Tell Sam the code."),
          spokenWord(0.6, "Life,"),
          spokenWord(0.9, "check my calendar"),
        ],
        // Absent greeting.
        [spokenWord(0, "Book"), spokenWord(1, "a table")],
        // Misheard greeting ("Hey Live").
        [
          spokenWord(0, "Hey"),
          spokenWord(0.3, "Live,"),
          spokenWord(0.8, "book a table"),
        ],
        // Bare greeting with no words after it yet (must not enable Send).
        [spokenWord(0, "See you later."), spokenWord(0.6, "Hey Life.")],
      ];
      for (const words of cases) {
        speech.heard = {
          durationSeconds: SECONDS,
          models: {},
          turns: [],
          words,
        };
        const res = await postPreview(services);
        expect(res.status).toBe(HTTP_OK);
        expect(await res.json()).toStrictEqual({ text: "", words: [] });
      }
    });
  });

  it("starts hearing a long ask early, for its voices", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      await postPreview(services, {
        seconds: 12,
        to: "2026-01-05T10:00:12.000Z",
      });
      // Not waited for by the answer.
      for (let i = 0; i < 100 && speech.priorities.length < 2; i += 1) {
        await Bun.sleep(5);
      }
      expect(speech.priorities).toStrictEqual(["interactive", "ordinary"]);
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

  it("allows audio when Mac dictation ended before the retained stretch and holds overlapping dictation", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      // Dictation ended 2 s before the retained audio's `from` (past the 1 s quiet slack).
      addQuietRange(env.db, {
        endedAt: "2026-01-05T09:59:58.000Z",
        id: "q-before",
        source: "com.example.dictation",
        startedAt: "2026-01-05T09:59:55.000Z",
      });
      const beforeRes = await postPreview(services);
      expect(beforeRes.status).toBe(HTTP_OK);
      expect(await beforeRes.json()).toMatchObject({
        text: "Hey Life, book a table",
      });
      expect(speech.dictates).toBe(1);

      // Dictation overlapping the retained stretch's opening boundary must be held.
      addQuietRange(env.db, {
        endedAt: "2026-01-05T10:00:00.200Z",
        id: "q-overlap",
        source: "com.example.dictation",
        startedAt: "2026-01-05T09:59:59.500Z",
      });
      const overlapRes = await postPreview(services);
      expect(overlapRes.status).toBe(HTTP_HELD);
      expect(await overlapRes.json()).toMatchObject({ error: "held" });
      expect(speech.dictates).toBe(1);
    });
  });

  it("holds audio longer than the stretch it names", async (): Promise<void> => {
    // 3 s of audio stamped as 1 s: a late burst whose stamps can't bound what it holds.
    await world(async (_, speech, services): Promise<void> => {
      const res = await postPreview(services, {
        to: "2026-01-05T10:00:01.000Z",
      });
      expect(res.status).toBe(HTTP_HELD);
      expect(await res.json()).toMatchObject({ error: "held" });
      expect(speech.dictates).toBe(0);
    });
  });

  it("refuses a stretch over 10 minutes", async (): Promise<void> => {
    await world(async (_, speech, services): Promise<void> => {
      const res = await postPreview(services, {
        to: "2026-01-05T10:10:00.001Z",
      });
      expect(res.status).toBe(HTTP_INVALID);
      expect(speech.dictates).toBe(0);
    });
  });

  it("continuation=1 previews uncovered follow-up speech without a second greeting while still honoring dictation exclusions", async (): Promise<void> => {
    await world(async (env, speech, services): Promise<void> => {
      speech.heard = {
        durationSeconds: SECONDS,
        models: {},
        turns: [],
        words: [spokenWord(0.2, "also"), spokenWord(0.6, "check the hotel")],
      };
      // Default route still withholds unanchored speech.
      const defaultRes = await postPreview(services);
      expect(defaultRes.status).toBe(HTTP_OK);
      expect(await defaultRes.json()).toStrictEqual({ text: "", words: [] });
      // Continuation preview returns trimmed follow-up text.
      const contRes = await postPreview(services, { continuation: true });
      expect(contRes.status).toBe(HTTP_OK);
      expect(await contRes.json()).toStrictEqual({
        text: "also check the hotel",
        words: speech.heard.words,
      });
      // Overlapping Mac dictation still holds continuation previews.
      addQuietRange(env.db, {
        endedAt: "2026-01-05T10:00:01.000Z",
        id: "q-cont",
        source: "com.example.dictation",
        startedAt: "2026-01-05T09:59:59.500Z",
      });
      const heldRes = await postPreview(services, { continuation: true });
      expect(heldRes.status).toBe(HTTP_HELD);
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
