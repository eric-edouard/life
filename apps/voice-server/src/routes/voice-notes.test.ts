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
  speech.busy = false;
  speech.blocks = 0;
});

const hybridApp = (overrides: Record<string, string | undefined> = {}) => {
  setSwitches(env.db, { transcriber: "hybrid" });
  return createApp(
    speechServices(mai, speech, env.db, {
      LIFE_CLOUD_SPEECH_SCOPE: "hybrid",
      ...overrides,
    })
  );
};
const VoiceNoteBody = z.object({
  durationMs: z.number(),
  text: z.string(),
  words: z.array(z.tuple([z.number(), z.number(), z.number()])),
});

const ask = (
  a: ReturnType<typeof hybridApp>,
  audio: Uint8Array<ArrayBuffer>,
  key: string,
  signal?: AbortSignal
) =>
  a.request(`/voice-notes/transcript?at=2026-11-19T10:50:37Z&key=${key}`, {
    body: audio,
    headers: {
      Authorization: `Bearer ${OWNER_TOKEN}`,
      "Content-Type": "audio/ogg",
    },
    method: "POST",
    signal,
  });
const LOCAL = "Hello Salut";
const sends = () =>
  mai.calls.filter((c) => c.path.endsWith("/audio/transcriptions"));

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
  const res = await ask(hybridApp(), pendantOgg(10), sha256Hex(randomUUID()));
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

test("a Thai turn goes to MAI once with route mai-turns; asked again, its words come back with no send", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = maiThai;
  const a = hybridApp();
  const key = sha256Hex(randomUUID());
  const first = VoiceNoteBody.parse(
    await (await ask(a, pendantOgg(60), key)).json()
  );
  expect(first.text).toContain("Hello");
  expect(first.text).toContain("สวัสดี");
  const again = await ask(a, pendantOgg(60), key);
  expect(await again.json()).toEqual(first);
  expect(sends()).toHaveLength(1);
  const heard = env.db
    .select()
    .from(voiceNoteHearings)
    .where(eq(voiceNoteHearings.key, key))
    .get();
  expect(heard).toMatchObject({
    billableSeconds: 4,
    route: "mai-turns",
    seconds: 60,
  });
});

test("MAI failing after it may have billed: the local words stand, never sent again", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = () => new Response("boom", { status: 500 });
  const a = hybridApp();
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
  expect(heard?.route).toBe("mai-turns");
  expect(heard?.doneAt).toBeInstanceOf(Date);
});

test("MAI taking nothing now: busy, and the note may be sent again", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = () => new Response("slow down", { status: 429 });
  const a = hybridApp();
  const key = sha256Hex(randomUUID());
  expect((await ask(a, pendantOgg(60), key)).status).toBe(503);
  mai.respond = maiThai;
  expect(
    VoiceNoteBody.parse(await (await ask(a, pendantOgg(60), key)).json()).text
  ).toContain("สวัสดี");
  expect(sends()).toHaveLength(2);
});

test("the speech service busy: 503; not Ogg Opus: 400", async () => {
  speech.busy = true;
  expect((await ask(hybridApp(), pendantOgg(5), sha256Hex("a"))).status).toBe(
    503
  );
  speech.busy = false;
  const res = await ask(hybridApp(), new Uint8Array([1, 2, 3]), sha256Hex("b"));
  expect(res.status).toBe(400);
});

test("a send cut off (a crash, a lost answer) is never sent again: past 5 minutes the Mac's words stand and route stays attributed", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = maiThai;
  const key = sha256Hex(randomUUID());
  env.db
    .insert(voiceNoteHearings)
    .values({
      claimedAt: new Date(),
      key,
      localText: LOCAL,
      route: "mai-turns",
    })
    .run();
  const a = hybridApp();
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
  expect(
    env.db
      .select()
      .from(voiceNoteHearings)
      .where(eq(voiceNoteHearings.key, key))
      .get()
  ).toMatchObject({
    billableSeconds: null,
    route: "mai-turns",
    seconds: null,
  });
});

test("initial voice note claim records route before POST leaves", async () => {
  speech.heard = MIXED_HEARD;
  let routeDuringPost: string | null | undefined;
  const key = sha256Hex(randomUUID());
  mai.respond = () => {
    routeDuringPost = env.db
      .select()
      .from(voiceNoteHearings)
      .where(eq(voiceNoteHearings.key, key))
      .get()?.route;
    return maiThai();
  };
  expect((await ask(hybridApp(), pendantOgg(60), key)).status).toBe(200);
  expect(routeDuringPost).toBe("mai-turns");
});

test("no MAI slot now (dictation holds the one): busy, nothing claimed, and the note goes once it is free", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = maiThai;
  setSwitches(env.db, { transcriber: "hybrid" });
  const s = speechServices(mai, speech, env.db, {
    LIFE_CLOUD_SPEECH_SCOPE: "hybrid",
    MAI_SLOTS: "1",
  });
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
  expect(
    VoiceNoteBody.parse(await (await ask(a, pendantOgg(60), key)).json()).text
  ).toContain("สวัสดี");
  expect(sends()).toHaveLength(1);
});

test("a note keeps its MAI slot until its words are stored: the next grant sees them", async () => {
  speech.heard = MIXED_HEARD;
  setSwitches(env.db, { transcriber: "hybrid" });
  const s = speechServices(mai, speech, env.db, {
    LIFE_CLOUD_SPEECH_SCOPE: "hybrid",
    MAI_SLOTS: "1",
  });
  const a = createApp(s);
  const key = sha256Hex(randomUUID());
  let next: Promise<unknown> = Promise.resolve();
  const seen: (Date | null)[] = [];
  mai.respond = () => {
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
    return maiThai();
  };
  expect((await ask(a, pendantOgg(60), key)).status).toBe(200);
  await next;
  expect(seen).toHaveLength(1);
  expect(seen[0]).toBeInstanceOf(Date);
});

test("a note whose caller left while the speech service heard it is never sent to MAI", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = maiThai;
  const left = new AbortController();
  speech.meanwhile = () => left.abort();
  try {
    await Promise.resolve(
      ask(hybridApp(), pendantOgg(60), sha256Hex(randomUUID()), left.signal)
    ).catch(() => undefined);
  } finally {
    speech.meanwhile = () => undefined;
  }
  expect(sends()).toHaveLength(0);
  expect(env.db.select().from(voiceNoteHearings).all()).toHaveLength(0);
});

const explicitMaiWithoutSpeech = () => {
  setSwitches(env.db, { transcriber: "mai" });
  return createApp(
    speechServices(mai, speech, env.db, {
      ...NO_SPEECH_SERVICE,
      LIFE_CLOUD_SPEECH_SCOPE: "mai",
    })
  );
};

test("with explicit mai mode and matching grant, all of the note goes to MAI once with route mai", async () => {
  mai.respond = maiThai;
  const key = sha256Hex(randomUUID());
  const res = await ask(explicitMaiWithoutSpeech(), pendantOgg(60), key);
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
  expect(heard).toMatchObject({
    billableSeconds: 4,
    route: "mai",
    seconds: 60,
  });
});

test("with no speech service and without explicit matching mai grant, nothing goes to MAI", async () => {
  mai.respond = maiThai;
  setSwitches(env.db, { transcriber: "hybrid" });
  const hybridNoHelper = createApp(
    speechServices(mai, speech, env.db, {
      ...NO_SPEECH_SERVICE,
      LIFE_CLOUD_SPEECH_SCOPE: "hybrid",
    })
  );
  expect(
    (await ask(hybridNoHelper, pendantOgg(60), sha256Hex(randomUUID()))).status
  ).toBe(503);

  // Stale DB `mai` with host `hybrid` grant: blocked.
  setSwitches(env.db, { transcriber: "mai" });
  expect(
    (await ask(hybridNoHelper, pendantOgg(60), sha256Hex(randomUUID()))).status
  ).toBe(503);
  expect(sends()).toHaveLength(0);
});

test("with explicit mai mode, MAI failing after it may have billed: no words, never sent again", async () => {
  mai.respond = () => new Response("boom", { status: 500 });
  const a = explicitMaiWithoutSpeech();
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

test("with explicit mai mode, transcription off: 503, nothing sent or claimed", async () => {
  mai.respond = maiThai;
  const a = explicitMaiWithoutSpeech();
  setSwitches(env.db, { transcription: false });
  try {
    const res = await ask(a, pendantOgg(60), sha256Hex(randomUUID()));
    expect(res.status).toBe(503);
  } finally {
    setSwitches(env.db, { transcription: true });
  }
  expect(speech.blocks).toBe(0);
  expect(sends()).toHaveLength(0);
  expect(env.db.select().from(voiceNoteHearings).all()).toHaveLength(0);
});

test("voice-note-words-timed: timed notes replay once; older untimed notes never rebill and retain attribution and old text", async () => {
  speech.heard = MIXED_HEARD;
  mai.respond = maiThai;
  const a = hybridApp();
  const key = sha256Hex(randomUUID());
  const first = VoiceNoteBody.parse(
    await (await ask(a, pendantOgg(60), key)).json()
  );
  const starts = first.words.map((w) => w[0]);
  expect(starts).toEqual(starts.toSorted((x, y) => x - y));
  expect(first.words.reduce((n, w) => n + w[2], 0)).toBe(first.text.length);
  expect(await (await ask(a, pendantOgg(60), key)).json()).toEqual(first);
  expect(sends()).toHaveLength(1);

  // Older untimed note stored before word times were kept: never rebilled, keeps old attribution and text.
  const oldKey = sha256Hex(randomUUID());
  const oldDone = new Date("2026-11-25T10:00:00.000Z");
  env.db
    .insert(voiceNoteHearings)
    .values({
      billableSeconds: 7.5,
      doneAt: oldDone,
      key: oldKey,
      localText: "local fallback",
      route: "turns",
      seconds: 30,
      text: "Historical Scribe text",
      words: null,
    })
    .run();
  const replayed: unknown = await (await ask(a, pendantOgg(30), oldKey)).json();
  expect(replayed).toEqual({
    durationMs: 30_000,
    text: "Historical Scribe text",
    words: [],
  });
  expect(sends()).toHaveLength(1);
  expect(
    env.db
      .select()
      .from(voiceNoteHearings)
      .where(eq(voiceNoteHearings.key, oldKey))
      .get()
  ).toMatchObject({
    billableSeconds: 7.5,
    doneAt: oldDone,
    route: "turns",
    text: "Historical Scribe text",
    words: null,
  });
});
