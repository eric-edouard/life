// "Words only": a recording is heard like any other, and its audio is gone once it was (words-only.ts). It never lies where
// an export or a backup looks.
import {
  afterAll,
  beforeEach,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { chmodSync, existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import {
  conversations,
  ownerVoice,
  people,
  sources,
  speechFragments,
  transcriptionJobs,
  transcripts,
  voiceClips,
  voiceSamples,
} from "@voice/db/schema";

import {
  fakeSpeechService,
  OWNER_TOKEN,
  pendantOgg,
  spokenTurn,
  spokenWord,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { oggOpusSeconds } from "../cut/audio";
import { cut, storeFragment } from "../cut/cutter";
import { services } from "../services";
import { assign, merge } from "../speakers/index";
import { memoryAudioStore } from "../store/audio/audio-store";
import { loadRecordingChoices } from "../store/audio/recording-choices";
import {
  archivedAudioDigests,
  readReferencedAudioKeys,
} from "../store/housekeeping/archive";
import { recoverHolding } from "../store/jobs/holding";
import { withHeldAudio } from "../store/jobs/holding-sweep";

const PENDANT = "limitless-pendant-1";
const T0 = Date.parse("2026-12-01T10:00:00Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const OWNER = "00000000-0000-4000-8000-000000000001";
const CLARA = "00000000-0000-4000-8000-000000000002";
const env = testDb();
const { db } = env;
const speech = fakeSpeechService();
const archive = db.$client.filename;
const holding = join(dirname(archive), "holding");
const axis = (n: number) =>
  Array.from({ length: 192 }, (_, i) => (i === n ? 1 : 0));

const world = () => {
  const plain = memoryAudioStore();
  const s = services(
    testConfig("http://localhost:1", {
      IDENTITY_SECRET: "speech-test-secret",
      IDENTITY_URL: `http://127.0.0.1:${speech.server.port}`,
      TRANSCRIBER: "local",
    }),
    db,
    { audio: withHeldAudio(db, plain) }
  );
  return { ...s, plain };
};
let s = world();
const at = (minute: number) => new Date(T0 + minute * MINUTE);
const choose = (
  revision: number,
  minute: number,
  audio = "words",
  voices = "everyone"
) => {
  db.$client.run(
    "insert into recording_choices (revision, at, voices, audio) values (?, ?, ?, ?)",
    [revision, +at(minute), voices, audio]
  );
  loadRecordingChoices(db);
};
const send = async (page: number, minute: number, sourceId = PENDANT) => {
  // Each its own length, so no two are the same audio.
  const seconds = 20 + page / 10;
  const bytes = pendantOgg(seconds);
  const answer = await storeFragment(
    db,
    s.audio,
    {
      audioSha256: sha256Hex(bytes),
      map: {
        segments: [[+at(minute), +at(minute) + seconds * 1000]],
        separatorMs: 0,
      },
      pages: [[page, page + 9]],
      sourceId,
    },
    bytes
  );
  if (typeof answer === "string") {
    throw new TypeError(answer);
  }
};
const jobs = () => db.select().from(transcriptionJobs).all();
const waiting = () =>
  existsSync(holding)
    ? readdirSync(holding, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => f.name)
    : [];
// Closes the block without sending it.
const close = () =>
  cut(db, s.audio, Date.now(), () => ({
    billableSeconds: 0,
    settingsHash: "test",
  }));
// Transcribed, and its voices read.
const hear = async () => {
  await s.worker.tick();
  await s.excerpts.pending();
};

beforeEach(async () => {
  await s.held.stop();
  await s.worker.stop();
  env.reset();
  db.$client.run("delete from recording_choices");
  rmSync(holding, { force: true, recursive: true });
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${holding}.sqlite${suffix}`, { force: true });
  }
  Object.assign(speech, {
    busy: false,
    cut: ([from, to]: [number, number]) => ({
      durationSeconds: to - from,
      embedding: axis(0),
    }),
    failing: false,
    heard: {
      durationSeconds: 20,
      models: {},
      turns: [spokenTurn(0, 20, "en")],
      words: Array.from({ length: 20 }, (_, i) =>
        spokenWord(i + 0.5, `word${i}`)
      ),
    },
  });
  setSystemTime(at(60));
  db.insert(people)
    .values([
      { id: OWNER, isOwner: true, name: "Owner" },
      { id: CLARA, name: "Clara" },
    ])
    .run();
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
  db.insert(conversations)
    .values({
      captureEndedAt: at(60),
      captureStartedAt: at(-60),
      id: crypto.randomUUID(),
      sourceId: PENDANT,
    })
    .run();
  s = world();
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

test("once heard, the words, the voice's sample and one short clip stay, and the audio is gone", async () => {
  choose(1, 0);
  await send(1, 1);
  expect(waiting()).toHaveLength(1);
  await hear();
  await s.letGoOfHeardAudio();
  expect(jobs()).toMatchObject([{ objectKey: null, state: "completed" }]);
  expect(db.select().from(transcripts).all()).toHaveLength(1);
  expect(db.select().from(voiceSamples).all()).toHaveLength(1);
  const [clip] = db.select().from(voiceClips).all();
  expect(clip).toMatchObject({ jobId: jobs()[0]?.id, personId: OWNER });
  expect(oggOpusSeconds(clip?.audio ?? new Uint8Array())).toBeCloseTo(10, 0);
  expect(waiting()).toEqual([]);
  // Never where a backup looks, not even for a moment.
  expect(s.plain.writes).toBe(0);
});

test("audio that waits to go is never played, though its words are there", async () => {
  choose(1, 1.5);
  await send(1, 1);
  await send(20, 2);
  await hear();
  const play = ({ id }: { id: string }) =>
    createApp(s).request(`/transcripts/${id}/audio`, {
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    });
  const [kept, held] = jobs().toSorted(
    (a, b) => +(a.captureStart ?? 0) - +(b.captureStart ?? 0)
  );
  if (!kept || !held) {
    throw new Error("two recordings were sent");
  }
  expect(held.objectKey).toStartWith("holding/");
  expect(held.state).toBe("completed");
  expect((await play(kept)).status).toBe(200);
  expect((await play(held)).status).toBe(404);
});

test("audio that waits is in no export and nothing misses it", async () => {
  choose(1, 0);
  await send(1, 1);
  expect([...readReferencedAudioKeys(archive)]).toEqual([]);
  await hear();
  expect(jobs()[0]?.objectKey).toStartWith("holding/blocks/");
  expect([...readReferencedAudioKeys(archive)]).toEqual([]);
  expect([...archivedAudioDigests(archive)]).toEqual([]);
});

test("audio to keep and audio to let go are never one file", async () => {
  choose(1, 1.5);
  await send(1, 1);
  await send(20, 2);
  await hear();
  await s.letGoOfHeardAudio();
  expect(
    jobs()
      .toSorted((a, b) => +(a.captureStart ?? 0) - +(b.captureStart ?? 0))
      .map((j) => j.objectKey?.split("/")[0] ?? null)
  ).toEqual(["blocks", null]);
  expect(s.plain.objects.size).toBe(1);
});

test("audio nobody could hear goes after 7 days, not before", async () => {
  choose(1, 0);
  speech.busy = true;
  await send(1, 1);
  await close();
  // The database stamps it with the real clock.
  db.update(transcriptionJobs)
    .set({ createdAt: at(60) })
    .run();
  setSystemTime(at(60 + 6 * 24 * 60));
  await s.letGoOfHeardAudio();
  expect(waiting()).toHaveLength(1);
  setSystemTime(new Date(+at(60) + 7 * DAY + MINUTE));
  await s.letGoOfHeardAudio();
  expect(waiting()).toEqual([]);
  expect(jobs()).toMatchObject([{ objectKey: null, state: "failed" }]);
});

test("a start keeps what waits; without the holding store, whoever has the pages is asked for them again", async () => {
  choose(1, 0);
  await send(1, 1);
  await close();
  await recoverHolding(db);
  expect(waiting()).toHaveLength(1);
  // Restored on another computer: the archive alone.
  rmSync(holding, { recursive: true });
  rmSync(`${holding}.sqlite`);
  await recoverHolding(db);
  await hear();
  expect(jobs()).toEqual([]);
  await send(1, 1);
  await hear();
  expect(jobs()).toMatchObject([{ state: "completed" }]);
});

test("a file that can't be deleted now is named by nothing, and a start deletes it", async () => {
  choose(1, 0);
  await send(1, 1);
  await hear();
  const failing = spyOn(s.audio, "delete").mockRejectedValue(new Error("busy"));
  await s.letGoOfHeardAudio();
  failing.mockRestore();
  expect(jobs()[0]?.objectKey).toBeNull();
  expect(waiting()).toHaveLength(1);
  await recoverHolding(db);
  expect(waiting()).toEqual([]);
});

test("any deletion there that fails is swept later, a joined fragment's too", async () => {
  choose(1, 0);
  await send(1, 1);
  const folder = join(holding, "fragments", PENDANT);
  const later = spyOn(globalThis, "setTimeout");
  chmodSync(folder, 0o500);
  await close();
  chmodSync(folder, 0o700);
  const delays = later.mock.calls.map(([, delay]) => delay);
  later.mockRestore();
  expect(waiting()).toHaveLength(2);
  expect(delays).toContain(600_000);
});

test("with only my conversations kept too, what enters is still words only", async () => {
  choose(1, 0, "words", "my_conversations");
  await send(1, 1);
  await s.held.pass();
  expect(db.select().from(speechFragments).all()).toHaveLength(1);
  await hear();
  await s.letGoOfHeardAudio();
  expect(jobs()).toMatchObject([{ objectKey: null, state: "completed" }]);
  expect(waiting()).toEqual([]);
  expect(s.plain.writes).toBe(0);
});

test("an import keeps its audio", async () => {
  choose(1, 0);
  await send(1, 1, "import:recorder");
  expect(s.plain.objects.size).toBe(1);
});

test("correcting the turn a clip was cut from drops it, though its person has other turns there; another turn's doesn't", async () => {
  Object.assign(speech, {
    cut: ([from, to]: [number, number]) => ({
      durationSeconds: to - from,
      // One voice, never twice the same numbers.
      embedding: axis(0).map((v, i) => (i === 1 ? from / 1000 : v)),
    }),
    heard: {
      durationSeconds: 20,
      models: {},
      turns: [spokenTurn(0, 11, "en"), spokenTurn(14, 20, "en")],
      words: Array.from({ length: 20 }, (_, i) =>
        spokenWord(i + 0.5, `word${i}`)
      ).filter((_, i) => i < 11 || i >= 14),
    },
  });
  choose(1, 0);
  await send(1, 1);
  await hear();
  await s.letGoOfHeardAudio();
  const turns = db.select().from(transcripts).all()[0]?.parsed.turns ?? [];
  expect(turns).toHaveLength(2);
  const correct = (turnIndex: number) =>
    assign(db, {
      jobId: jobs()[0]?.id ?? "",
      speakerLabel: turns[turnIndex]?.speakerId ?? "",
      target: { kind: "person", personId: CLARA },
      turnIndex,
    });
  correct(1);
  expect(db.select().from(voiceClips).all()).toHaveLength(1);
  correct(0);
  expect(db.select().from(voiceClips).all()).toEqual([]);
});

test("the owner says it was somebody else: the clip isn't kept as his; two people made one keep the longer", async () => {
  choose(1, 0);
  await send(1, 1);
  await hear();
  await s.letGoOfHeardAudio();
  const [job] = jobs();
  const [turn] = db.select().from(transcripts).all()[0]?.parsed.turns ?? [];
  const jobId = job?.id ?? "";
  assign(db, {
    jobId,
    speakerLabel: turn?.speakerId ?? "",
    target: { kind: "person", personId: CLARA },
    turnIndex: null,
  });
  expect(db.select().from(voiceClips).all()).toEqual([]);
  const other = crypto.randomUUID();
  db.insert(people).values({ id: other, name: "Clara M" }).run();
  const clip = {
    audio: new Uint8Array(1),
    embeddings: [axis(1)],
    jobId,
    modelId: "test/ecapa",
    modelRevision: "r1",
  };
  db.insert(voiceClips)
    .values([
      { ...clip, durationSeconds: 3, personId: CLARA },
      { ...clip, durationSeconds: 8, personId: other },
    ])
    .run();
  merge(db, CLARA, other);
  expect(db.select().from(voiceClips).all()).toMatchObject([
    { durationSeconds: 8, personId: CLARA },
  ]);
});
