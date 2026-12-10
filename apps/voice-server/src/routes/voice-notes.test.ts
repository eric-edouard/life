import {
  afterAll,
  beforeAll,
  beforeEach,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { sha256Hex } from "@life/server/src/core/hash";
import { voiceNoteHearings } from "@voice/db/schema/voice-note-hearings";
import { eq } from "drizzle-orm";
import { createApp } from "../app";
import { setSwitches } from "../store/switches";
import {
  fakeElevenLabs,
  fakeSpeechService,
  heardInBangkok,
  MIXED_HEARD,
  NO_SPEECH_SERVICE,
  OWNER_TOKEN,
  pendantOgg,
  scribeThai,
  speechServices,
  spokenTurn,
  spokenWord,
  testDb,
} from "../test-support/testing";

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
  speech.busy = false;
  speech.blocks = 0;
  heardInBangkok(env.db);
});

const app = () => createApp(speechServices(scribe, speech, env.db));
const ask = (
  a: ReturnType<typeof app>,
  audio: Uint8Array,
  key: string,
  signal?: AbortSignal
) =>
  a.request(`/voice-notes/transcript?at=2026-11-19T10:50:37Z&key=${key}`, {
    body: audio as BodyInit,
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "audio/ogg",
    },
    method: "POST",
    signal,
  });
const LOCAL = "Hello Salut";
const sends = () =>
  scribe.calls.filter((c) => c.path.endsWith("/speech-to-text"));

test("voice-note-duration-before-play: an English note is heard on the Mac alone", async () => {
  speech.heard = {
    durationSeconds: 10,
    models: {},
    turns: [spokenTurn(0, 10, "en")],
    words: [
      spokenWord(1, "See"),
      spokenWord(2, "you"),
      spokenWord(3, "tonight"),
    ],
  };
  const res = await ask(app(), pendantOgg(10), sha256Hex(randomUUID()));
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    durationMs: 10_000,
    text: "See you tonight",
    words: [
      [1000, 1300, 3],
      [2000, 2300, 4],
      [3000, 3300, 8],
    ],
  });
  expect(sends()).toHaveLength(0);
});

test("a Thai turn goes to Scribe once; asked again, its words come back with no send", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = scribeThai;
  const a = app();
  const key = sha256Hex(randomUUID());
  const first = await (await ask(a, pendantOgg(60), key)).json();
  expect(first.text).toContain("Hello");
  expect(first.text).toContain("สวัสดี");
  const again = await ask(a, pendantOgg(60), key);
  expect(await again.json()).toEqual(first);
  expect(sends()).toHaveLength(1);
});

test("Scribe failing after it may have billed: the local words stand, never sent again", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = () => new Response("boom", { status: 500 });
  const a = app();
  const key = sha256Hex(randomUUID());
  const localWords = {
    durationMs: 60_000,
    text: LOCAL,
    words: [
      [1000, 1300, 5],
      [15_000, 15_300, 6],
    ],
  };
  expect(await (await ask(a, pendantOgg(60), key)).json()).toEqual(localWords);
  expect(await (await ask(a, pendantOgg(60), key)).json()).toEqual(localWords);
  expect(sends()).toHaveLength(1);
  // Its seconds are not known to be billed: spending reads it as may have been (no seconds).
  const heard = env.db
    .select()
    .from(voiceNoteHearings)
    .all()
    .find((h) => h.key === key);
  expect(heard?.billableSeconds ?? null).toBeNull();
  expect(heard?.doneAt).toBeInstanceOf(Date);
});

test("Scribe taking nothing now: busy, and the note may be sent again", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = () => new Response("slow down", { status: 429 });
  const a = app();
  const key = sha256Hex(randomUUID());
  expect((await ask(a, pendantOgg(60), key)).status).toBe(503);
  scribe.respond = scribeThai;
  expect((await (await ask(a, pendantOgg(60), key)).json()).text).toContain(
    "สวัสดี"
  );
  expect(sends()).toHaveLength(2);
});

test("the speech service busy: 503; not Ogg Opus: 400", async () => {
  speech.busy = true;
  expect((await ask(app(), pendantOgg(5), sha256Hex("a"))).status).toBe(503);
  speech.busy = false;
  const res = await ask(app(), new Uint8Array([1, 2, 3]), sha256Hex("b"));
  expect(res.status).toBe(400);
});

test("a send cut off (a crash, a lost answer) is never sent again: past 5 minutes the Mac's words stand", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = scribeThai;
  const key = sha256Hex(randomUUID());
  env.db
    .insert(voiceNoteHearings)
    .values({ claimedAt: new Date(), key, localText: LOCAL })
    .run();
  const a = app();
  expect((await ask(a, pendantOgg(60), key)).status).toBe(503);
  setSystemTime(Date.now() + 6 * 60 * 1000);
  try {
    expect(await (await ask(a, pendantOgg(60), key)).json()).toEqual({
      durationMs: 60_000,
      text: LOCAL,
      words: [],
    });
  } finally {
    setSystemTime();
  }
  expect(sends()).toHaveLength(0);
});

test("no Scribe slot now (dictation holds the one): busy, nothing claimed, and the note goes once it is free", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = scribeThai;
  const s = speechServices(scribe, speech, env.db, { ELEVENLABS_SLOTS: "1" });
  const a = createApp(s);
  let free: () => void = () => undefined;
  const dictation = s.worker.paidSend(
    "dictation",
    { priority: "interactive", waitMs: 0 },
    () => null,
    () =>
      new Promise<void>((end) => {
        free = end;
      })
  );
  const key = sha256Hex(randomUUID());
  expect((await ask(a, pendantOgg(60), key)).status).toBe(503);
  expect(sends()).toHaveLength(0);
  expect(env.db.select().from(voiceNoteHearings).all()).toHaveLength(0);
  free();
  await dictation;
  expect((await (await ask(a, pendantOgg(60), key)).json()).text).toContain(
    "สวัสดี"
  );
  expect(sends()).toHaveLength(1);
});

test("a note keeps its Scribe slot until its words are stored: the next grant sees them", async () => {
  speech.heard = MIXED_HEARD;
  const s = speechServices(scribe, speech, env.db, { ELEVENLABS_SLOTS: "1" });
  const a = createApp(s);
  const key = sha256Hex(randomUUID());
  let next: Promise<unknown> = Promise.resolve();
  const seen: (Date | null)[] = [];
  scribe.respond = (call) => {
    if (call.path.endsWith("/v1/user/subscription")) {
      return Response.json({});
    }
    next = s.worker.paidSend(
      "dictation",
      { priority: "interactive", waitMs: 5000 },
      () => {
        seen.push(
          env.db.select().from(voiceNoteHearings).get()?.doneAt ?? null
        );
        return null;
      },
      () => Promise.resolve()
    );
    return scribeThai();
  };
  expect((await ask(a, pendantOgg(60), key)).status).toBe(200);
  await next;
  expect(seen).toHaveLength(1);
  expect(seen[0]).toBeInstanceOf(Date);
});

test("a note whose caller left while the speech service heard it is never sent to Scribe", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = scribeThai;
  const left = new AbortController();
  speech.meanwhile = () => left.abort();
  try {
    await Promise.resolve(
      ask(app(), pendantOgg(60), sha256Hex(randomUUID()), left.signal)
    ).catch(() => undefined);
  } finally {
    speech.meanwhile = () => undefined;
  }
  expect(sends()).toHaveLength(0);
  expect(env.db.select().from(voiceNoteHearings).all()).toHaveLength(0);
});

const withoutSpeechService = () =>
  createApp(speechServices(scribe, speech, env.db, NO_SPEECH_SERVICE));

test("with no speech service, all of the note goes to Scribe once", async () => {
  scribe.respond = scribeThai;
  const key = sha256Hex(randomUUID());
  const res = await ask(withoutSpeechService(), pendantOgg(60), key);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    durationMs: 60_000,
    text: "สวัสดี",
    words: [[500, 800, 6]],
  });
  expect(speech.blocks).toBe(0);
  expect(sends()).toHaveLength(1);
  const heard = env.db
    .select()
    .from(voiceNoteHearings)
    .all()
    .find((h) => h.key === key);
  expect(heard).toMatchObject({ route: "scribe", seconds: 60 });
});

test("with no speech service, Scribe failing after it may have billed: no words, never sent again", async () => {
  scribe.respond = () => new Response("boom", { status: 500 });
  const a = withoutSpeechService();
  const key = sha256Hex(randomUUID());
  expect(await (await ask(a, pendantOgg(60), key)).json()).toEqual({
    durationMs: 60_000,
    text: "",
    words: [],
  });
  expect(await (await ask(a, pendantOgg(60), key)).json()).toEqual({
    durationMs: 60_000,
    text: "",
    words: [],
  });
  expect(speech.blocks).toBe(0);
  expect(sends()).toHaveLength(1);
});

test("with no speech service, transcription off: 503, nothing sent or claimed", async () => {
  scribe.respond = scribeThai;
  setSwitches(env.db, { transcription: false });
  try {
    const res = await ask(
      withoutSpeechService(),
      pendantOgg(60),
      sha256Hex(randomUUID())
    );
    expect(res.status).toBe(503);
  } finally {
    setSwitches(env.db, { transcription: true });
  }
  expect(speech.blocks).toBe(0);
  expect(sends()).toHaveLength(0);
  expect(env.db.select().from(voiceNoteHearings).all()).toHaveLength(0);
});

test("voice-note-words-timed: a note's words come with their times, kept, so asked again nothing is heard; one stored before times is heard again once", async () => {
  speech.heard = MIXED_HEARD;
  scribe.respond = scribeThai;
  const a = app();
  const key = sha256Hex(randomUUID());
  const first = await (await ask(a, pendantOgg(60), key)).json();
  const starts = first.words.map((w: number[]) => w[0]);
  expect(starts).toEqual(starts.toSorted((x: number, y: number) => x - y));
  expect(
    first.words.reduce((n: number, w: number[]) => n + (w[2] ?? 0), 0)
  ).toBe(first.text.length);
  expect(await (await ask(a, pendantOgg(60), key)).json()).toEqual(first);
  expect(sends()).toHaveLength(1);
  // Heard before word times were kept: heard again once, its seconds added to its first hearing's.
  env.db
    .update(voiceNoteHearings)
    .set({ billableSeconds: 2, words: null })
    .where(eq(voiceNoteHearings.key, key))
    .run();
  expect(await (await ask(a, pendantOgg(60), key)).json()).toEqual(first);
  expect(await (await ask(a, pendantOgg(60), key)).json()).toEqual(first);
  expect(sends()).toHaveLength(2);
  const kept = env.db.select().from(voiceNoteHearings).get();
  expect(kept?.billableSeconds ?? 0).toBeGreaterThan(2);
  expect(kept?.words).toEqual(first.words);
});
