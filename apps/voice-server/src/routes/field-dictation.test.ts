import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "bun:test";

import { z } from "zod";

import {
  fakeMai,
  fakeSpeechService,
  MIXED_HEARD,
  maiThai,
  NO_SPEECH_SERVICE,
  OWNER_TOKEN,
  pendantOgg,
  speechServices,
  spokenTurn,
  spokenPhrase,
  spokenWord,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { loadSwitches, setSwitches } from "../store/housekeeping/switches";

const mai = fakeMai();
const speech = fakeSpeechService();
let env: Awaited<ReturnType<typeof testDb>>;
beforeAll(() => {
  env = testDb();
});
afterAll(async () => {
  env.drop();
  await mai.server.stop(true);
  await speech.server.stop(true);
});
beforeEach(() => {
  env.reset();
  loadSwitches(env.db);
  mai.calls.length = 0;
  speech.priorities.length = 0;
  speech.blocks = 0;
  speech.phrases = null;
});

const LONG = 60_000;
const servicesWith = (overrides: Record<string, string | undefined> = {}) =>
  speechServices(mai, speech, env.db, {
    LIFE_CLOUD_SPEECH_SCOPE: "hybrid",
    ...overrides,
  });
const hybridServices = (overrides: Record<string, string | undefined> = {}) => {
  setSwitches(env.db, { transcriber: "hybrid" });
  return servicesWith(overrides);
};
const maiOnlyServices = (
  overrides: Record<string, string | undefined> = {}
) => {
  setSwitches(env.db, { transcriber: "mai" });
  return speechServices(mai, speech, env.db, {
    ...NO_SPEECH_SERVICE,
    LIFE_CLOUD_SPEECH_SCOPE: "mai",
    ...overrides,
  });
};
const dictate = (
  a = createApp(hybridServices()),
  audio = pendantOgg(60),
  path = "/dictation/composer"
) =>
  a.request(path, {
    body: audio as BodyInit,
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "audio/ogg",
    },
    method: "POST",
  });
const sends = () =>
  mai.calls.filter((c) => c.path.endsWith("/audio/transcriptions"));
const TextBody = z.object({ text: z.string() });
const ErrorBody = z.object({ error: z.string() });

// Whatever the route touched, no table holds the dictation's words.
const keptIn = (words: string) =>
  env.db.$client
    .query<{ name: string }, []>(
      "select name from sqlite_master where type = 'table'"
    )
    .all()
    .map((row) => row.name)
    .filter((table) =>
      JSON.stringify(
        env.db.$client.query(`select * from "${table}"`).all()
      ).includes(words)
    );

const heardEvents = (): unknown[] =>
  env.db.$client
    .query<{ fields: string }, []>(
      `select fields from events where name = 'dictation.heard'`
    )
    .all()
    .map((row): unknown => JSON.parse(row.fields));

test("English is heard on the Mac alone, ahead of other work, and nothing of it is kept", async () => {
  speech.heard = {
    durationSeconds: 3,
    models: {},
    turns: [spokenTurn(0, 3, "en")],
    words: [spokenWord(0.5, "Morning")],
  };
  const res = await dictate(undefined, pendantOgg(3));
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ text: "Morning" });
  expect(speech.priorities).toEqual(["interactive"]);
  expect(sends()).toHaveLength(0);
  expect(keptIn("Morning")).toEqual([]);
  const lastHeard = z
    .looseObject({
      route: z.string(),
      speechMs: z.number(),
      totalMs: z.number(),
    })
    .parse(heardEvents().at(-1));
  expect(lastHeard.route).toBe("local");
});

test("a Thai turn waits for the held slot, then goes to MAI once, ahead of an older ordinary waiter", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = maiThai;
  const s = hybridServices({ MAI_SLOTS: "1" });
  const order: string[] = [];
  let free: () => void = () => undefined;
  let heldSend: Promise<unknown> = Promise.resolve();
  // The one slot is held, and an ordinary send waits for it.
  await new Promise<void>((holding) => {
    heldSend = s.worker.paidSend(
      "a block",
      { priority: "ordinary", waitMs: LONG },
      () => null,
      () => {
        holding();
        return new Promise<void>((end) => {
          free = end;
        });
      }
    );
  });
  const older = s.worker.paidSend(
    "another block",
    { priority: "ordinary", waitMs: LONG },
    () => null,
    () => {
      order.push("ordinary");
      return Promise.resolve();
    }
  );
  const { paidSend } = s.worker;
  const joined = new Promise<void>((join) => {
    s.worker.paidSend = (key, until, claim, post) => {
      join();
      return paidSend(key, until, claim, () => {
        order.push("dictation");
        return post();
      });
    };
  });
  const asked = dictate(createApp(s));
  await joined;
  await Bun.sleep(0);
  expect(sends()).toHaveLength(0);
  free();
  const res = await asked;
  await Promise.all([heldSend, older]);
  expect(res.status).toBe(200);
  expect(TextBody.parse(await res.json()).text).toBe("Hello สวัสดี Salut");
  expect(order).toEqual(["dictation", "ordinary"]);
  expect(sends()).toHaveLength(1);
});

test("MAI answering no words for a Thai turn: the field says it again, never the Mac's words alone", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = () =>
    Response.json({
      language: "tha",
      text: "",
      usage: { cost: 0.0005, seconds: 4 },
      words: [],
    });
  const res = await dictate();
  expect(res.status).toBe(502);
  expect(ErrorBody.parse(await res.json()).error).toBe("transcription_failed");
});

test("hybrid mode keeps local turns local even when most of the recording is nonlocal", async () => {
  speech.heard = {
    durationSeconds: 60,
    models: {},
    turns: [
      spokenTurn(0, 40, "th"),
      spokenTurn(40, 50, "en"),
      spokenTurn(50, 50.7, "en"),
    ],
    words: [spokenWord(41, "Hello"), spokenWord(50.1, "No")],
  };
  mai.respond = () =>
    Response.json({
      language: "tha",
      text: "สวัสดี",
      usage: { cost: 0.001, seconds: 40 },
      words: [{ end: 0.8, speaker: 0, start: 0.5, word: "สวัสดี" }],
    });
  const res = await dictate();
  expect(res.status).toBe(200);
  expect(TextBody.parse(await res.json()).text).toBe("สวัสดี Hello No");
  expect(sends()).toHaveLength(1);
});

test("MAI failing after it may have billed: 502; refusing with 429: 503", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = () => new Response("boom", { status: 500 });
  const res = await dictate();
  expect(res.status).toBe(502);
  expect(ErrorBody.parse(await res.json()).error).toBe("transcription_failed");
  mai.respond = () => new Response("slow down", { status: 429 });
  expect((await dictate()).status).toBe(503);
  expect(sends()).toHaveLength(2);
});

test("the speech service busy or its answer cut off: 503; not Ogg Opus: 400", async () => {
  speech.busy = true;
  try {
    expect((await dictate(undefined, pendantOgg(5))).status).toBe(503);
  } finally {
    speech.busy = false;
  }
  speech.cutOff = true;
  try {
    expect((await dictate(undefined, pendantOgg(5))).status).toBe(503);
  } finally {
    speech.cutOff = false;
  }
  expect((await dictate(undefined, new Uint8Array([1, 2, 3]))).status).toBe(
    400
  );
  expect(sends()).toHaveLength(0);
});

test("with explicit mai mode and matching grant, all of the dictation goes to MAI once", async () => {
  mai.respond = maiThai;
  const audio = pendantOgg(5);
  const res = await dictate(createApp(maiOnlyServices()), audio);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ text: "สวัสดี" });
  expect(speech.blocks).toBe(0);
  expect(sends()).toHaveLength(1);
  // One excerpt, all of it: the payload MAI was sent is the whole recording.
  const sentBase64 = sends()[0]?.body?.input_audio?.data;
  expect(
    sentBase64 !== undefined && sentBase64 !== ""
      ? Buffer.from(sentBase64, "base64").byteLength
      : 0
  ).toBe(audio.byteLength);
  expect(heardEvents().at(-1)).toMatchObject({ route: "mai", seconds: 5 });
});

test("with explicit mai mode, what the phone sends while he speaks is heard here, never by MAI", async () => {
  speech.heard = MIXED_HEARD;
  setSwitches(env.db, { transcriber: "mai" });
  const app = createApp(servicesWith({ LIFE_CLOUD_SPEECH_SCOPE: "mai" }));
  const res = await app.request("/dictation/composer", {
    body: pendantOgg(5) as BodyInit,
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "audio/ogg",
      "X-Preview": "1",
    },
    method: "POST",
  });
  expect(res.status).toBe(200);
  expect(sends()).toHaveLength(0);
});

test("with explicit mai mode, silence: MAI answers no words, and so does the field", async () => {
  mai.respond = () =>
    Response.json({
      language: "eng",
      text: "",
      usage: { cost: 0.0001, seconds: 5 },
      words: [],
    });
  const res = await dictate(createApp(maiOnlyServices()), pendantOgg(5));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ text: "" });
  expect(sends()).toHaveLength(1);
});

test("with explicit mai mode, MAI failing after it may have billed: 502", async () => {
  mai.respond = () => new Response("boom", { status: 500 });
  const res = await dictate(createApp(maiOnlyServices()), pendantOgg(5));
  expect(res.status).toBe(502);
  expect(ErrorBody.parse(await res.json()).error).toBe("transcription_failed");
  expect(speech.blocks).toBe(0);
  expect(sends()).toHaveLength(1);
});

test("with explicit mai mode, transcription off: 503 and nothing sent", async () => {
  mai.respond = maiThai;
  const app = createApp(maiOnlyServices());
  setSwitches(env.db, { transcription: false });
  try {
    const res = await dictate(app, pendantOgg(5));
    expect(res.status).toBe(503);
    expect(ErrorBody.parse(await res.json()).error).toBe("identity_busy");
  } finally {
    setSwitches(env.db, { transcription: true });
  }
  expect(speech.blocks).toBe(0);
  expect(sends()).toHaveLength(0);
});

test("mismatched or absent LIFE_CLOUD_SPEECH_SCOPE never sends field dictation to MAI", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = maiThai;
  setSwitches(env.db, { transcriber: "mai" });
  const staleMaiApp = createApp(
    speechServices(mai, speech, env.db, {
      ...NO_SPEECH_SERVICE,
      LIFE_CLOUD_SPEECH_SCOPE: "hybrid",
    })
  );
  expect((await dictate(staleMaiApp, pendantOgg(5))).status).toBe(503);
  expect(sends()).toHaveLength(0);
});

test("a computer with no speech service says it isn't set up, never that it is busy", async () => {
  setSwitches(env.db, { transcriber: "local" });
  const res = await dictate(
    createApp(speechServices(mai, speech, env.db, NO_SPEECH_SERVICE)),
    pendantOgg(5)
  );
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({ error: "transcription_off" });
});

test("the same recording sent again, its answer lost to a stalled Mac: heard once, the same words twice", async () => {
  mai.respond = maiThai;
  const app = createApp(maiOnlyServices());
  const audio = pendantOgg(5);
  const first = await dictate(app, audio);
  const again = await dictate(app, audio);
  expect(await again.json()).toEqual(await first.json());
  expect(sends()).toHaveLength(1);
});

test("mac-only-field-dictation: even with MAI available the phone cannot mint a streaming token", async () => {
  const response = await createApp(hybridServices()).request(
    "/live-words/token",
    {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
      method: "POST",
    }
  );
  expect(response.status).toBe(403);
  expect(mai.calls).toHaveLength(0);
});

test("local mode with a speech service never sends even Thai dictation to MAI", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = maiThai;
  setSwitches(env.db, { transcriber: "local" });
  const res = await dictate(createApp(servicesWith()));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ text: "Hello Salut", unsure: true });
  expect(sends()).toHaveLength(0);
});

const duration = 3;
const ok = 200;
const unavailable = 503;
const compose = (app = createApp(hybridServices())): Promise<Response> =>
  Promise.resolve(dictate(app, pendantOgg(duration), "/dictation/composer"));
describe("mac-only-field-dictation", () => {
  it.each(["en", "fr", "de", "es", "it", "pt"])(
    "uses Parakeet alone with cloud selected (%s)",
    async (language) => {
      speech.heard = {
        durationSeconds: 3,
        models: {},
        turns: [{ ...spokenTurn(0, duration, "en"), language }],
        words: [spokenWord(0, "One"), spokenWord(1, "two.")],
      };
      const app = createApp(hybridServices());
      expect(await (await compose(app)).json()).toStrictEqual({
        text: "One two.",
      });
      expect(await (await compose(app)).json()).toStrictEqual({
        text: "One two.",
      });
      expect(speech.blocks).toBe(1);
      expect(mai.calls).toHaveLength(0);
    }
  );

  const english = spokenTurn(0, 2, "en");
  it.each([
    { turns: [spokenTurn(0, duration, "th")] },
    { turns: [{ ...english, language: "ja" }] },
    { turns: [{ ...english, language: "und" }] },
    { turns: [] },
  ])(
    "unsupported or unidentified speech leaves the prompt unchanged in local mode %#",
    async ({ turns }) => {
      setSwitches(env.db, { transcriber: "local" });
      speech.heard = {
        durationSeconds: 3,
        models: {},
        turns: [...turns],
        words: [spokenWord(0, "unreliable")],
      };
      expect(
        await (await compose(createApp(servicesWith()))).json()
      ).toStrictEqual({
        text: "",
      });
      expect(mai.calls).toHaveLength(0);
    }
  );

  it("hybrid composer keeps previews local and routes nonlocal final turns to MAI", async () => {
    speech.heard = MIXED_HEARD;
    mai.respond = maiThai;
    const app = createApp(hybridServices());
    const audio = pendantOgg(60);
    speech.resumables.length = 0;
    const preview = await app.request("/dictation/composer", {
      body: audio as BodyInit,
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "Content-Type": "audio/ogg",
        "X-Preview": "1",
      },
      method: "POST",
    });
    expect(preview.status).toBe(ok);
    expect(speech.resumables).toStrictEqual([true]);
    expect(mai.calls).toHaveLength(0);

    const final = await dictate(app, audio, "/dictation/composer");
    expect(final.status).toBe(ok);
    expect(await final.json()).toStrictEqual({ text: "Hello สวัสดี Salut" });
    expect(sends()).toHaveLength(1);
    expect(speech.priorities).toContain("interactive");
  });

  it("hybrid composer final in local languages is heard once, by Parakeet alone", async () => {
    speech.heard = {
      durationSeconds: duration,
      models: {},
      turns: [spokenTurn(0, 1, "en"), spokenTurn(1, duration, "fr")],
      words: [spokenWord(0, "Hello"), spokenWord(1, "Salut")],
    };
    const before = { blocks: speech.blocks, dictates: speech.dictates };
    const final = await compose();
    expect(await final.json()).toStrictEqual({ text: "Hello Salut" });
    expect(speech.blocks).toBe(before.blocks + 1);
    expect(speech.dictates).toBe(before.dictates + 1);
    expect(mai.calls).toHaveLength(0);
  });

  // Regression case composer-foreign-phrase-in-a-local-turn (23 Dec 2026).
  it("composer-foreign-phrase-in-a-local-turn: Parakeet's words for a Thai phrase come back marked unsure", async () => {
    speech.heard = {
      durationSeconds: duration,
      models: {},
      turns: [spokenTurn(0, duration, "en")],
      words: [spokenWord(0, "Tell"), spokenWord(1, "sawadee")],
    };
    speech.phrases = [
      { language: "en", scores: { en: 0.99 }, worded: true },
      { language: "th", scores: { th: 0.95 }, worded: true },
    ];
    const final = await compose();
    expect(await final.json()).toStrictEqual({
      text: "Tell sawadee",
      unsure: true,
    });
    expect(mai.calls).toHaveLength(0);
  });

  // Regression case composer-short-phrase-sent-to-the-cloud (23 Dec 2026): a short French phrase labeled Occitan sent the final to MAI.
  it("composer-short-phrase-sent-to-the-cloud: a doubtful phrase with words stays local, its scores on the event", async () => {
    speech.heard = {
      durationSeconds: duration,
      models: {},
      turns: [],
      words: [spokenWord(0, "Bonjour"), spokenWord(1, "Salut")],
    };
    speech.phrases = [
      spokenPhrase("oc", { ca: 0.2, fr: 0.05, oc: 0.6 }),
      spokenPhrase("fr"),
    ];
    const before = speech.blocks;
    expect(await (await compose()).json()).toStrictEqual({
      text: "Bonjour Salut",
    });
    expect(speech.blocks).toBe(before + 1);
    expect(mai.calls).toHaveLength(0);
    expect(heardEvents().at(-1)).toMatchObject({
      phrases: "oc 0.60 local 0.05, fr 0.98 local 0.98",
      route: "local",
    });
  });

  it.each([
    [
      "sure of another language",
      spokenPhrase("th", { en: 0.04, th: 0.9 }),
      "th 0.90 local 0.04",
    ],
    [
      "doubtful, no words",
      spokenPhrase("th", { en: 0.3, th: 0.5 }, false),
      "th 0.50 local 0.30 no words",
    ],
  ])(
    "a phrase %s still goes to MAI, its scores on the event",
    async (_, phrase, event) => {
      speech.heard = MIXED_HEARD;
      speech.phrases = [spokenPhrase("en"), phrase];
      mai.respond = maiThai;
      const final = await dictate(
        createApp(hybridServices()),
        pendantOgg(60),
        "/dictation/composer"
      );
      expect(await final.json()).toStrictEqual({ text: "Hello สวัสดี Salut" });
      expect(sends()).toHaveLength(1);
      expect(heardEvents().at(-1)).toMatchObject({
        phrases: `en 0.98 local 0.98, ${event}`,
        route: "turns",
      });
    }
  );

  it("hybrid composer refuses a remote speech service without calling MAI", async () => {
    const remote = hybridServices();
    remote.config.IDENTITY_URL = "https://example.invalid";
    mai.respond = maiThai;
    expect((await compose(createApp(remote))).status).toBe(unavailable);
    expect(mai.calls).toHaveLength(0);
    expect(speech.blocks).toBe(0);
  });
});
describe("composer isolation", () => {
  it("refuses a remote speech service", async () => {
    const remote = hybridServices();
    remote.config.IDENTITY_URL = "https://example.invalid";
    expect((await compose(createApp(remote))).status).toBe(unavailable);
    expect(mai.calls).toHaveLength(0);
    expect(speech.blocks).toBe(0);
  });
});
