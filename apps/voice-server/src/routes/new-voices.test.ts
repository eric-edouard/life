// What waits to be deleted, heard, kept or deleted now from the owner's phone (keeping/held-voices.ts `strangers`).
import {
  afterAll,
  beforeEach,
  expect,
  onTestFinished,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import {
  conversations,
  heldPages,
  ownerVoice,
  people,
  recordingChoices,
  sources,
  speechFragments,
} from "@voice/db/schema";
import { z } from "zod";

import {
  fakeSpeechService,
  pendantOgg,
  spokenTurn,
  spokenWord,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { oggOpusSeconds } from "../cut/audio";
import { storeFragment } from "../cut/cutter";
import { services } from "../services";
import { loadRecordingChoices } from "../store/audio/recording-choices";

const PENDANT = "limitless-pendant-1";
const T0 = Date.parse("2026-12-01T10:00:00Z");
const HOUR = 3_600_000;
const OWNER = "00000000-0000-4000-8000-000000000001";
const SECRET = "marmalade";
const env = testDb();
const { db } = env;
const speech = fakeSpeechService();
const folder = dirname(db.$client.filename);
const s = services(
  testConfig("http://localhost:1", {
    DEVICE_TOKEN_HASH: sha256Hex("device-test"),
    IDENTITY_SECRET: "speech-test-secret",
    IDENTITY_URL: `http://127.0.0.1:${speech.server.port}`,
    LIFE_TOKEN_HASH: sha256Hex("life-test"),
  }),
  db
);
const app = createApp(s);
const ask = (path: string, method = "GET", token = "device-test") =>
  app.request(path, { headers: { Authorization: `Bearer ${token}` }, method });
const Waiting = z.object({
  voices: z.array(
    z.object({ deletedAt: z.string(), id: z.string(), isUnheard: z.boolean() })
  ),
});
const waiting = async () =>
  Waiting.parse(await (await ask("/new-voices")).json()).voices;

const axis = (n: number) =>
  Array.from({ length: 192 }, (_, i) => (i === n ? 1 : 0));
let voice = 1;
const at = (minute: number) => new Date(T0 + minute * 60_000);
const talk = (n: number, from: number, to: number) => {
  const id = `00000000-0000-8000-8000-${String(n).padStart(12, "0")}`;
  db.insert(conversations)
    .values({
      captureEndedAt: at(to),
      captureStartedAt: at(from),
      id,
      sourceId: PENDANT,
    })
    .run();
  return id;
};
async function send(page: number, segments: [number, number][]) {
  const bytes = pendantOgg(
    segments.reduce((sum, [from, to]) => sum + to - from, 0) / 1000
  );
  await storeFragment(
    db,
    s.audio,
    {
      audioSha256: sha256Hex(bytes),
      map: { segments, separatorMs: 0 },
      pages: [[page, page + 9]],
      sourceId: PENDANT,
    },
    bytes
  );
}
const spoken = (minute: number): [number, number][] => [
  [+at(minute), +at(minute) + 20_000],
];
const outcomes = () =>
  db
    .select()
    .from(heldPages)
    .all()
    .toSorted((a, b) => (a.pages[0]?.[0] ?? 0) - (b.pages[0]?.[0] ?? 0))
    .map((r) => r.outcome);

beforeEach(async () => {
  await s.held.stop();
  await s.worker.stop();
  env.reset();
  rmSync(join(folder, "holding"), { force: true, recursive: true });
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(join(folder, `holding.sqlite${suffix}`), { force: true });
  }
  voice = 1;
  Object.assign(speech, {
    blocks: 0,
    busy: false,
    cut: ([from, to]: [number, number]) => ({
      durationSeconds: to - from,
      embedding: axis(voice),
    }),
    failing: false,
    heard: {
      durationSeconds: 20,
      models: {},
      turns: [spokenTurn(0, 20, "en")],
      words: Array.from({ length: 20 }, (_, i) =>
        spokenWord(i + 0.5, `${SECRET}${i}`)
      ),
    },
    meanwhile: () => undefined,
    meanwhileEmbed: undefined,
    ranges: [],
  });
  setSystemTime(at(60));
  db.insert(recordingChoices)
    .values({
      at: new Date(T0 - HOUR),
      audio: "audio_and_words",
      revision: 1,
      voices: "my_conversations",
    })
    .run();
  loadRecordingChoices(db);
  db.insert(people).values({ id: OWNER, isOwner: true, name: "Owner" }).run();
  db.insert(ownerVoice)
    .values({
      durationSeconds: 10,
      embedding: axis(0),
      modelId: "test/ecapa",
      modelRevision: "r1",
      personId: OWNER,
    })
    .run();
  db.insert(sources)
    .values({ heardThrough: at(60), id: PENDANT, sentThrough: at(60) })
    .run();
  const poke = spyOn(s.worker, "poke").mockImplementation(() => undefined);
  onTestFinished(() => poke.mockRestore());
});
afterAll(async () => {
  setSystemTime();
  await s.held.stop();
  await s.worker.stop();
  await speech.server.stop(true);
  db.$client.run("delete from recording_choices");
  loadRecordingChoices(db);
  env.drop();
});

test("while everyone's voice is kept nothing waits, and asking makes no holding store", async () => {
  db.$client.run("delete from recording_choices");
  loadRecordingChoices(db);
  await send(1, spoken(0));
  expect(await waiting()).toEqual([]);
  expect((await ask(`/new-voices/${OWNER}/clip`)).status).toBe(404);
  expect((await ask(`/new-voices/${OWNER}/keep`, "POST")).status).toBe(404);
  expect(existsSync(join(folder, "holding.sqlite"))).toBe(false);
});

test("only the owner's phone hears one: a few seconds and their words, of which nothing is stored", async () => {
  const id = talk(1, 0, 5);
  await send(1, spoken(0));
  await s.held.pass();
  expect(await waiting()).toMatchObject([
    {
      deletedAt: new Date(+at(60) + 24 * HOUR).toISOString(),
      id,
      isUnheard: false,
    },
  ]);
  for (const [path, method] of [
    ["/new-voices", "GET"],
    [`/new-voices/${id}/clip`, "GET"],
    [`/new-voices/${id}/keep`, "POST"],
    [`/new-voices/${id}`, "DELETE"],
  ] as const) {
    expect((await ask(path, method, "life-test")).status).toBe(403);
  }
  const heard = await ask(`/new-voices/${id}/clip`);
  expect(heard.headers.get("cache-control")).toBe("no-store");
  const clip = z
    .object({ audio: z.string(), words: z.string() })
    .parse(await heard.json());
  expect(clip.words).toStartWith(`${SECRET}0 ${SECRET}1 `);
  expect(oggOpusSeconds(Buffer.from(clip.audio, "base64"))).toBeCloseTo(10, 0);
  for (const file of readdirSync(folder).filter((f) => f.includes("sqlite"))) {
    expect(readFileSync(join(folder, file)).includes(SECRET)).toBe(false);
  }
  expect(outcomes()).toEqual([null]);
  speech.failing = true;
  expect(await (await ask(`/new-voices/${id}/clip`)).json()).toMatchObject({
    words: null,
  });
});

test("Keep lets the whole conversation in, what comes later of it too, and no other", async () => {
  const id = talk(1, 0, 10);
  talk(2, 30, 40);
  await send(1, spoken(0));
  await send(40, spoken(31));
  await s.held.pass();
  expect((await ask(`/new-voices/${id}/keep`, "POST")).status).toBe(204);
  await send(20, spoken(6));
  await s.held.pass();
  expect(outcomes()).toEqual(["released", "released", null]);
  expect(db.select().from(speechFragments).all()).toHaveLength(2);
  expect((await ask(`/new-voices/${id}/keep`, "POST")).status).toBe(404);
});

test("Delete now takes that conversation alone; what comes later of it is heard, and stays if the owner speaks", async () => {
  const id = talk(1, 0, 10);
  const other = talk(2, 30, 40);
  await send(1, spoken(0));
  await send(40, spoken(31));
  await s.held.pass();
  expect((await ask(`/new-voices/${id}`, "DELETE")).status).toBe(204);
  expect(outcomes()).toEqual(["deleted", null]);
  expect((await waiting()).map((v) => v.id)).toEqual([other]);
  expect(readdirSync(join(folder, "holding"))).toHaveLength(1);
  voice = 0;
  await send(20, spoken(6));
  await s.held.pass();
  expect(outcomes()).toEqual(["deleted", "released", null]);
});

test("a recording over two conversations: one deleted now is gone from the page, the other still decides", async () => {
  const first = talk(1, 0, 0.2);
  const second = talk(2, 0.3, 0.6);
  await send(1, [
    [+at(0), +at(0.2)],
    [+at(0.3), +at(0.6)],
  ]);
  await s.held.pass();
  expect((await waiting()).map((v) => v.id)).toEqual([second, first]);
  await ask(`/new-voices/${first}`, "DELETE");
  expect((await waiting()).map((v) => v.id)).toEqual([second]);
  expect(outcomes()).toEqual([null]);
  await ask(`/new-voices/${second}/keep`, "POST");
  expect(outcomes()).toEqual(["released"]);
  // Only what was said in the one kept.
  expect(db.select().from(speechFragments).all()).toMatchObject([
    { map: { segments: [[+at(0.3), +at(0.6)]] } },
  ]);
});

test("one nobody could check shows after an hour, with the day it goes", async () => {
  speech.failing = true;
  await send(1, spoken(0));
  await s.held.pass();
  expect(await waiting()).toEqual([]);
  setSystemTime(+at(60) + 2 * HOUR);
  expect(await waiting()).toMatchObject([
    {
      deletedAt: new Date(+at(60) + 7 * 24 * HOUR).toISOString(),
      isUnheard: true,
    },
  ]);
});
