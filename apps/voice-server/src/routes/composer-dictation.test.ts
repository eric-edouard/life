import { describe, expect, it } from "bun:test";

import {
  fakeMai,
  fakeSpeechService,
  OWNER_TOKEN,
  pendantOgg,
  speechServices,
  spokenTurn,
  spokenPhrase,
  spokenWord,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { setSwitches } from "../store/index";

const SHORT_SECONDS = 3;
const LONG_SECONDS = 67;
const MID_START = 30;
const SECOND_START = 31;
const HTTP_OK = 200;
const HTTP_BUSY = 503;

const postDictation = (
  app: ReturnType<typeof createApp>,
  path: string,
  ogg: Uint8Array,
  isPreview = false,
  signal?: AbortSignal
): Promise<Response> => {
  const headers = new Headers();
  headers.set("Authorization", `Bearer ${OWNER_TOKEN}`);
  headers.set("Content-Type", "audio/ogg");
  if (isPreview) {
    headers.set("X-Preview", "1");
  }
  return Promise.resolve(
    app.request(path, {
      body: new Blob([ogg.slice()]),
      headers,
      method: "POST",
      signal,
    })
  );
};

const withServers = async (
  run: (
    env: ReturnType<typeof testDb>,
    mai: ReturnType<typeof fakeMai>,
    speech: ReturnType<typeof fakeSpeechService>
  ) => Promise<void>
): Promise<void> => {
  const env = testDb();
  const mai = fakeMai();
  const speech = fakeSpeechService();
  try {
    await run(env, mai, speech);
  } finally {
    await mai.server.stop(true);
    await speech.server.stop(true);
  }
};

describe("composer fast Parakeet", (): void => {
  it("keeps a long recording with a supported stretch, and says its Thai may be wrong", async (): Promise<void> => {
    await withServers(async (env, mai, speech): Promise<void> => {
      setSwitches(env.db, { transcriber: "local" });
      speech.heard = {
        durationSeconds: LONG_SECONDS,
        models: {},
        turns: [
          spokenTurn(0, MID_START, "en"),
          spokenTurn(SECOND_START, LONG_SECONDS, "th"),
        ],
        words: [spokenWord(0, "Long"), spokenWord(1, "prompt.")],
      };
      const app = createApp(speechServices(mai, speech, env.db));
      const res = await postDictation(
        app,
        "/dictation/composer",
        pendantOgg(SHORT_SECONDS)
      );
      expect(await res.json()).toStrictEqual({
        text: "Long prompt.",
        unsure: true,
      });
    });
  });

  // Regression case composer-language-heard-and-dropped (1 Jan 2027): Parakeet wrote Greek and Dutch, and the answer was empty.
  it.each([
    ["el", "Καλημέρα", "Καλημέρα"],
    ["nl", "Goedemorgen", "Goedemorgen"],
    ["hi", "subh", ""],
  ] as const)(
    "keeps %s words only when Parakeet writes that language",
    async (language, said, text) => {
      await withServers(async (env, mai, speech): Promise<void> => {
        setSwitches(env.db, { transcriber: "local" });
        speech.heard = {
          durationSeconds: SHORT_SECONDS,
          models: {},
          turns: [spokenTurn(0, SHORT_SECONDS, language)],
          words: [spokenWord(0, said)],
        };
        const app = createApp(speechServices(mai, speech, env.db));
        const final = await postDictation(
          app,
          "/dictation/composer",
          pendantOgg(SHORT_SECONDS)
        );
        expect(await final.json()).toStrictEqual({ text });
        expect(mai.calls).toHaveLength(0);
      });
    }
  );

  it("never caches a preview, and holds back words Parakeet cannot write", async (): Promise<void> => {
    await withServers(async (env, mai, speech): Promise<void> => {
      setSwitches(env.db, { transcriber: "local" });
      speech.heard = {
        durationSeconds: SHORT_SECONDS,
        models: {},
        turns: [spokenTurn(0, SHORT_SECONDS, "pl")],
        words: [spokenWord(0, "Live"), spokenWord(1, "preview")],
      };
      const app = createApp(speechServices(mai, speech, env.db));
      const ogg = pendantOgg(SHORT_SECONDS);
      const first = await postDictation(app, "/dictation/composer", ogg, true);
      const second = await postDictation(app, "/dictation/composer", ogg, true);
      expect(await first.json()).toStrictEqual({ text: "Live preview" });
      expect(await second.json()).toStrictEqual({ text: "Live preview" });
      expect(speech.dictates).toBe(2);
      expect(speech.previews).toStrictEqual([true, true]);
      speech.phrases = [spokenPhrase("th")];
      const foreign = await postDictation(
        app,
        "/dictation/composer",
        ogg,
        true
      );
      expect(await foreign.json()).toStrictEqual({ text: "" });
    });
  });

  it("never returns unsupported sound-alikes or truncates composer words when hybrid diarization routes no turn", async (): Promise<void> => {
    await withServers(async (env, mai, speech): Promise<void> => {
      setSwitches(env.db, { transcriber: "hybrid" });
      let mode: "unsupported" | "partial" = "unsupported";
      const mixedSpeech = Bun.serve({
        fetch: (req) => {
          const url = new URL(req.url);
          if (url.pathname === "/dictate") {
            if (mode === "unsupported") {
              return Response.json({
                durationSeconds: SHORT_SECONDS,
                models: {},
                phrases: [
                  {
                    language: "haw",
                    scores: { en: 0.04, haw: 0.34 },
                    worded: false,
                  },
                  {
                    language: "jw",
                    scores: { en: 0.04, jw: 0.34 },
                    worded: true,
                  },
                ],
                words: [spokenWord(0, "garbled"), spokenWord(1, "noise")],
              });
            }
            return Response.json({
              durationSeconds: SHORT_SECONDS,
              models: {},
              phrases: [
                spokenPhrase("en"),
                {
                  language: "haw",
                  scores: { en: 0.02, haw: 0.4 },
                  worded: false,
                },
              ],
              words: [
                spokenWord(0, "First"),
                spokenWord(0.5, "sentence"),
                spokenWord(1.2, "and"),
                spokenWord(1.6, "last"),
                spokenWord(2, "sentence"),
              ],
            });
          }
          // Diarized /transcribe finds all turns local (routed = []), but drops the first sentence.
          return Response.json({
            durationSeconds: SHORT_SECONDS,
            models: {},
            turns: [spokenTurn(0, SHORT_SECONDS, "en")],
            words: [spokenWord(1.6, "last"), spokenWord(2, "sentence")],
          });
        },
        port: 0,
      });
      try {
        const app = createApp(
          speechServices(mai, speech, env.db, {
            IDENTITY_URL: `http://127.0.0.1:${mixedSpeech.port}`,
            LIFE_CLOUD_SPEECH_SCOPE: "hybrid",
          })
        );
        const ogg1 = pendantOgg(SHORT_SECONDS);
        const res1 = await postDictation(app, "/dictation/composer", ogg1);
        expect(res1.status).toBe(HTTP_OK);
        expect(await res1.json()).toStrictEqual({ text: "" });

        mode = "partial";
        const ogg2 = pendantOgg(SHORT_SECONDS + 1);
        const res2 = await postDictation(app, "/dictation/composer", ogg2);
        expect(res2.status).toBe(HTTP_OK);
        expect(await res2.json()).toStrictEqual({
          text: "First sentence and last sentence",
          unsure: true,
        });
      } finally {
        await mixedSpeech.stop(true);
      }
    });
  });
});

describe("composer retry cache", (): void => {
  it("never caches empty answers so retry re-runs", async (): Promise<void> => {
    await withServers(async (env, mai, speech): Promise<void> => {
      setSwitches(env.db, { transcriber: "local" });
      speech.heard = {
        durationSeconds: SHORT_SECONDS,
        models: {},
        turns: [],
        words: [spokenWord(0, "retry")],
      };
      const app = createApp(speechServices(mai, speech, env.db));
      const ogg = pendantOgg(SHORT_SECONDS);
      const empty = await postDictation(app, "/dictation/composer", ogg);
      expect(await empty.json()).toStrictEqual({ text: "" });
      const recovered = {
        durationSeconds: SHORT_SECONDS,
        models: {},
        turns: [spokenTurn(0, SHORT_SECONDS, "en")],
        words: [spokenWord(0, "recovered")],
      };
      Object.assign(speech, { heard: recovered });
      const retry = await postDictation(app, "/dictation/composer", ogg);
      expect(await retry.json()).toStrictEqual({ text: "recovered" });
    });
  });
});

describe("composer shared final", (): void => {
  it("decouples shared final retry from caller A abort while preserving uncached preview abort", async (): Promise<void> => {
    await withServers(async (env, mai, speech): Promise<void> => {
      setSwitches(env.db, { transcriber: "local" });
      let calls = 0;
      let upstreamAborted = false;
      let arrived = Promise.withResolvers<void>();
      let release = Promise.withResolvers<void>();
      const slowSpeech = Bun.serve({
        fetch: async (req) => {
          calls += 1;
          req.signal.addEventListener("abort", () => {
            upstreamAborted = true;
          });
          arrived.resolve();
          await release.promise;
          return Response.json({
            durationSeconds: SHORT_SECONDS,
            models: {},
            phrases: [spokenPhrase("en")],
            words: [spokenWord(0, "Survived")],
          });
        },
        port: 0,
      });
      try {
        const app = createApp(
          speechServices(mai, speech, env.db, {
            IDENTITY_URL: `http://127.0.0.1:${slowSpeech.port}`,
          })
        );
        const ogg = pendantOgg(SHORT_SECONDS);

        // Final request: Caller A aborts mid-flight; Caller B joins the shared hearing and succeeds.
        const controllerA = new AbortController();
        const reqA = postDictation(
          app,
          "/dictation/composer",
          ogg,
          false,
          controllerA.signal
        );
        await arrived.promise;
        controllerA.abort();
        await Bun.sleep(20);
        const reqB = postDictation(app, "/dictation/composer", ogg, false);
        release.resolve();
        const [resA, resB] = await Promise.all([reqA, reqB]);
        expect(resA.status).toBe(HTTP_OK);
        expect(resB.status).toBe(HTTP_OK);
        expect(await resB.json()).toStrictEqual({ text: "Survived" });
        expect(calls).toBe(1);
        expect(upstreamAborted).toBe(false);

        // Preview request: uncached, so caller abort cancels the upstream speech call immediately.
        arrived = Promise.withResolvers<void>();
        release = Promise.withResolvers<void>();
        const controllerP = new AbortController();
        const previewReq = postDictation(
          app,
          "/dictation/composer",
          ogg,
          true,
          controllerP.signal
        );
        await arrived.promise;
        controllerP.abort();
        const previewRes = await previewReq;
        expect(previewRes.status).toBe(HTTP_BUSY);
        expect(calls).toBe(2);
      } finally {
        release.resolve();
        await slowSpeech.stop(true);
      }
    });
  });
});
