import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { createApp } from "../app";
import { setSwitches } from "../switches";
import {
  fakeElevenLabs,
  fakeSpeechService,
  heardInBangkok,
  MIXED_HEARD,
  OWNER_TOKEN,
  pendantOgg,
  scribeThai,
  speechServices,
  spokenTurn,
  spokenWord,
  testDb,
} from "../testing";

const scribe = fakeElevenLabs();
const speech = fakeSpeechService();
let env: Awaited<ReturnType<typeof testDb>>;
beforeAll(() => {
  env = testDb();
});
afterAll(() => {
  env.drop();
  scribe.server.stop(true);
  speech.server.stop(true);
});
beforeEach(() => {
  env.reset();
  scribe.calls.length = 0;
  speech.priorities.length = 0;
  speech.blocks = 0;
  heardInBangkok(env.db);
});

const LONG = 60_000;
const servicesWith = (overrides: Record<string, string | undefined> = {}) =>
  speechServices(scribe, speech, env.db, overrides);
const dictate = (a = createApp(servicesWith()), audio = pendantOgg(60)) =>
  a.request("/dictation/transcript", {
    body: audio as BodyInit,
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "audio/ogg",
    },
    method: "POST",
  });
const sends = () =>
  scribe.calls.filter((c) => c.path.endsWith("/speech-to-text"));
// Whatever the route touched, no table holds the dictation's words.
const keptIn = (words: string) =>
  env.db.$client
    .query("select name from sqlite_master where type = 'table'")
    .all()
    .map((row) => (row as { name: string }).name)
    .filter((table) =>
      JSON.stringify(
        env.db.$client.query(`select * from "${table}"`).all()
      ).includes(words)
    );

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
  const heard = env.db.$client
    .query(`select fields from events where name = 'dictation.heard'`)
    .all()
    .map((row) => JSON.parse((row as { fields: string }).fields));
  expect(heard.at(-1)).toMatchObject({
    route: "local",
    speechMs: expect.any(Number),
    totalMs: expect.any(Number),
  });
});

test("a Thai turn waits for the held slot, then goes to Scribe once, ahead of an older ordinary waiter", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = scribeThai;
  const s = servicesWith({ ELEVENLABS_SLOTS: "1" });
  const order: string[] = [];
  let free: () => void = () => undefined;
  // The one slot is held, and an ordinary send waits for it.
  await new Promise<void>((holding) => {
    s.worker.paidSend(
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
  // Its wait joins the line once the credits' first read settles: within this turn's microtasks.
  await Bun.sleep(0);
  expect(sends()).toHaveLength(0);
  free();
  const res = await asked;
  await older;
  expect(res.status).toBe(200);
  expect((await res.json()).text).toBe("Hello สวัสดี Salut");
  expect(order).toEqual(["dictation", "ordinary"]);
  expect(sends()).toHaveLength(1);
});

test("Scribe answering no words for a Thai turn: the field says it again, never the Mac's words alone", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = () =>
    Response.json({
      language_code: "tha",
      language_probability: 0.9,
      words: [],
    });
  const res = await dictate();
  expect(res.status).toBe(502);
  expect((await res.json()).error).toBe("transcription_failed");
});

test("mostly Thai, heard whole: a short turn whose Mac words Scribe left out answers 502", async () => {
  speech.heard = {
    durationSeconds: 60,
    models: {},
    // The last turn is under a second: never judged, but its "No" is the Mac's word the merge drops.
    turns: [
      spokenTurn(0, 40, "th"),
      spokenTurn(40, 50, "en"),
      spokenTurn(50, 50.7, "en"),
    ],
    words: [spokenWord(41, "Hello"), spokenWord(50.1, "No")],
  };
  const heardBy = (words: [number, string][]) => () =>
    Response.json({
      language_code: "tha",
      language_probability: 0.9,
      words: words.map(([start, text]) => ({
        end: start + 0.3,
        speaker_id: "speaker_0",
        start,
        text,
        type: "word",
      })),
    });
  scribe.respond = heardBy([
    [0.5, "สวัสดี"],
    [41, "Hello"],
  ]);
  expect((await dictate()).status).toBe(502);
  scribe.respond = heardBy([
    [0.5, "สวัสดี"],
    [41, "Hello"],
    [50.1, "No"],
  ]);
  const res = await dictate();
  expect(res.status).toBe(200);
  expect((await res.json()).text).toBe("สวัสดี Hello No");
  expect(sends()).toHaveLength(2);
});

test("Scribe failing after it may have billed: 502; refusing: 503", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = () => new Response("boom", { status: 500 });
  const res = await dictate();
  expect(res.status).toBe(502);
  expect((await res.json()).error).toBe("transcription_failed");
  scribe.respond = () => new Response("slow down", { status: 429 });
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

// No speech service to ask: Windows, or a Mac with speaker recognition off.
const NO_SPEECH_SERVICE = {
  IDENTITY_SECRET: undefined,
  IDENTITY_URL: undefined,
};
const heardEvents = () =>
  env.db.$client
    .query(`select fields from events where name = 'dictation.heard'`)
    .all()
    .map((row) => JSON.parse((row as { fields: string }).fields));

test("with no speech service, all of the dictation goes to Scribe once", async () => {
  scribe.respond = scribeThai;
  const audio = pendantOgg(5);
  const res = await dictate(createApp(servicesWith(NO_SPEECH_SERVICE)), audio);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ text: "สวัสดี" });
  expect(speech.blocks).toBe(0);
  expect(sends()).toHaveLength(1);
  // One excerpt, all of it: the file Scribe was sent is the whole recording.
  const sent = sends()[0]?.form?.get("file");
  expect((sent as File).size).toBe(audio.byteLength);
  expect(heardEvents().at(-1)).toMatchObject({ route: "scribe", seconds: 5 });
});

test("with no speech service, silence: Scribe answers no words, and so does the field", async () => {
  scribe.respond = () =>
    Response.json({ language_code: "eng", language_probability: 1, words: [] });
  const res = await dictate(
    createApp(servicesWith(NO_SPEECH_SERVICE)),
    pendantOgg(5)
  );
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ text: "" });
  expect(sends()).toHaveLength(1);
});

test("with no speech service, Scribe failing after it may have billed: 502", async () => {
  scribe.respond = () => new Response("boom", { status: 500 });
  const res = await dictate(
    createApp(servicesWith(NO_SPEECH_SERVICE)),
    pendantOgg(5)
  );
  expect(res.status).toBe(502);
  expect((await res.json()).error).toBe("transcription_failed");
  expect(speech.blocks).toBe(0);
  expect(sends()).toHaveLength(1);
});

test("with no speech service, transcription off: 503 and nothing sent", async () => {
  scribe.respond = scribeThai;
  setSwitches(env.db, { transcription: false });
  try {
    const res = await dictate(
      createApp(servicesWith(NO_SPEECH_SERVICE)),
      pendantOgg(5)
    );
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("identity_busy");
  } finally {
    setSwitches(env.db, { transcription: true });
  }
  expect(speech.blocks).toBe(0);
  expect(sends()).toHaveLength(0);
});

test("the same recording sent again, its answer lost to a stalled Mac: heard once, the same words twice", async () => {
  scribe.respond = scribeThai;
  const app = createApp(servicesWith(NO_SPEECH_SERVICE));
  const audio = pendantOgg(5);
  const first = await dictate(app, audio);
  const again = await dictate(app, audio);
  expect(await again.json()).toEqual(await first.json());
  expect(sends()).toHaveLength(1);
});

test("local mode with a speech service never sends even Thai dictation to Scribe", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = scribeThai;
  setSwitches(env.db, { transcriber: "local" });
  try {
    const res = await dictate();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "Hello Salut" });
    expect(sends()).toHaveLength(0);
  } finally {
    setSwitches(env.db, { transcriber: "speech" });
  }
});
