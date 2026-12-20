import { describe, expect, it } from "bun:test";

import { createApp } from "../app";
import { setSwitches } from "../store/index";
import {
  fakeMai,
  fakeSpeechService,
  OWNER_TOKEN,
  pendantOgg,
  speechServices,
  spokenTurn,
  spokenWord,
  testDb,
} from "../test-support/testing";

const SHORT_SECONDS = 3;
const LONG_SECONDS = 67;
const MID_START = 30;
const SECOND_START = 31;
const HTTP_OK = 200;
const HTTP_BUSY = 503;
const REMOTE_GRANT_KEY = "LIFE_REMOTE_DICTATION_GRANTED";
const CLOUD_SCOPE_KEY = "LIFE_CLOUD_SPEECH_SCOPE";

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
  it("keeps long recordings when clip language is supported", async (): Promise<void> => {
    await withServers(async (env, mai, speech): Promise<void> => {
      setSwitches(env.db, { transcriber: "local" });
      speech.heard = {
        durationSeconds: LONG_SECONDS,
        models: {},
        turns: [
          spokenTurn(0, MID_START, "en"),
          spokenTurn(SECOND_START, LONG_SECONDS, "en"),
        ],
        words: [spokenWord(0, "Long"), spokenWord(1, "prompt.")],
      };
      speech.dictateLanguage = "en";
      const app = createApp(speechServices(mai, speech, env.db));
      const res = await postDictation(
        app,
        "/dictation/composer",
        pendantOgg(SHORT_SECONDS)
      );
      expect(await res.json()).toStrictEqual({ text: "Long prompt." });
    });
  });

  it("skips cache and language gate on preview", async (): Promise<void> => {
    await withServers(async (env, mai, speech): Promise<void> => {
      setSwitches(env.db, { transcriber: "local" });
      speech.heard = {
        durationSeconds: SHORT_SECONDS,
        models: {},
        turns: [spokenTurn(0, SHORT_SECONDS, "th")],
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

describe("composer remote MAI dictation", (): void => {
  it("refuses without LIFE_REMOTE_DICTATION_GRANTED even with Pendant mai scope", async (): Promise<void> => {
    await withServers(async (env, mai, speech): Promise<void> => {
      setSwitches(env.db, { transcriber: "mai" });
      const app = createApp(
        speechServices(mai, speech, env.db, { [CLOUD_SCOPE_KEY]: "mai" })
      );
      const res = await postDictation(
        app,
        "/dictation/composer/remote",
        pendantOgg(SHORT_SECONDS)
      );
      expect(res.status).toBe(HTTP_BUSY);
      expect(mai.calls).toHaveLength(0);
    });
  });

  it("transcribes with LIFE_REMOTE_DICTATION_GRANTED independently of Pendant scope", async (): Promise<void> => {
    await withServers(async (env, mai, speech): Promise<void> => {
      setSwitches(env.db, { transcriber: "local" });
      mai.respond = (): Response =>
        Response.json({
          text: "Hello from MAI",
          usage: { seconds: SHORT_SECONDS },
        });
      const app = createApp(
        speechServices(mai, speech, env.db, {
          [CLOUD_SCOPE_KEY]: undefined,
          [REMOTE_GRANT_KEY]: "1",
        })
      );
      const ogg = pendantOgg(SHORT_SECONDS);
      const res = await postDictation(app, "/dictation/composer/remote", ogg);
      expect(res.status).toBe(HTTP_OK);
      expect(await res.json()).toStrictEqual({ text: "Hello from MAI" });
      const again = await postDictation(app, "/dictation/composer/remote", ogg);
      expect(await again.json()).toStrictEqual({ text: "Hello from MAI" });
      expect(mai.calls).toHaveLength(1);
      // Remote composer ignores X-Preview so identical bytes still hit the retry cache without extra MAI billing.
      const ignoredPreview = await postDictation(
        app,
        "/dictation/composer/remote",
        ogg,
        true
      );
      expect(ignoredPreview.status).toBe(HTTP_OK);
      expect(mai.calls).toHaveLength(1);
    });
  });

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
            language: "en",
            models: {},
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
