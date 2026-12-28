// Historical computer call recordings (`computer:` sources, capture retired):
// already-accepted `raw_pages` drain cleanly through labeling/cutting/grouping and stay isolated from Pendant turns,
// while every HTTP write route rejects new `computer:` uploads.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { sha256Hex } from "@life/server/src/core/hash";
import type { JobMap } from "@voice/db/schema";
import {
  conversations,
  quietRanges,
  rawPages,
  sources,
  speechFragments,
  transcriptionJobs,
} from "@voice/db/schema";
import { eq, isNull } from "drizzle-orm";

import { createApp } from "../app";
import { archiveHealth } from "../backup/archive-health";
import { cut } from "../cut/cutter";
import { groupSource } from "../cut/grouping";
import { feed } from "../reads/feed";
import { services } from "../services";
import { memoryAudioStore } from "../store/audio-store";
import { bought, pagesKey, storeAudio } from "../store/index";
import { turn } from "../test-support/recognize-fixture";
import {
  mapJob,
  OWNER_TOKEN,
  seedTranscript,
  storeTranscript,
  testConfig,
  testDb,
} from "../test-support/testing";
import { priceAdmission } from "../transcribe/mai-pricing";
import { rebuildTurns } from "../transcribe/turns";
import type { VadWorker } from "./page-audio";
import { pageProcessor } from "./page-processing";
import { computerPackets } from "./page-rules";

const LIFE = "life-test-token";
const MAC = "computer:mac-1";
const PENDANT = "pendant-1";
const T = Date.parse("2026-12-20T03:00:00.140Z");
const SECOND = 1000;
const MINUTE = 60 * SECOND;

let env: ReturnType<typeof testDb>;
beforeAll(() => {
  env = testDb();
});
afterAll(() => {
  env.drop();
});
beforeEach(() => {
  env.reset();
});

// Silero, as if everything recorded were speech but the last `tail` ms of the call.
const vadHearing = (until: number): VadWorker => ({
  label: (req, packetsNow) => {
    packetsNow();
    const millis = req.end - req.start;
    const frames = Math.ceil(millis / 32);
    return Promise.resolve(
      req.final
        ? {
            power: new Float64Array(Math.ceil(millis / 1000)).fill(1),
            probabilities: Float32Array.from({ length: frames }, (_, i) =>
              req.start + i * 32 < until ? 1 : 0
            ),
          }
        : null
    );
  },
  life: () => 0,
  stop: () => undefined,
});

// One second of 20 ms packets (SILK wideband, mono, one frame), each after its length.
const TOC = 9 * 8;
const pageOf = (fill: number) =>
  new Uint8Array(
    Array.from({ length: 50 }, (_, i) => [0, 3, TOC, fill % 256, i]).flat()
  );

function setup(until: number) {
  const audio = memoryAudioStore();
  const at = { now: T };
  const pages = pageProcessor(
    env.db,
    audio,
    { poke: () => undefined },
    { now: () => at.now, vad: vadHearing(until) }
  );
  const s = services(
    testConfig("http://localhost:1", { LIFE_TOKEN_HASH: sha256Hex(LIFE) }),
    env.db,
    { audio, intelligence: null, pages, search: null }
  );
  return { app: createApp(s), at, audio, pages };
}
type World = ReturnType<typeof setup>;

/** Seeds already-accepted `raw_pages` (`codec = 'computer'`), simulating audio uploaded just before upgrade. */
async function seedStoredPages(
  { audio }: World,
  first: number,
  seconds: number,
  { from = T + first * SECOND, source = MAC } = {}
) {
  const all = Array.from({ length: seconds }, (_, i) => pageOf(first + i));
  const bytes = new Uint8Array(Buffer.concat(all));
  const sha = sha256Hex(bytes);
  const key = pagesKey(source, first, sha);
  expect(await storeAudio(audio, key, bytes, sha)).toBe(true);
  env.db.insert(sources).values({ id: source }).onConflictDoNothing().run();
  let offset = 0;
  for (const [i, p] of all.entries()) {
    env.db
      .insert(rawPages)
      .values({
        codec: "computer",
        length: p.length,
        objectKey: key,
        offset,
        pageIndex: first + i,
        sha256: sha256Hex(p),
        sourceId: source,
        startAt: new Date(from + i * SECOND),
      })
      .onConflictDoNothing()
      .run();
    offset += p.length;
  }
}

async function upload(
  { app }: World,
  first: number,
  seconds: number,
  {
    codec = "computer",
    from = T + first * SECOND,
    source = MAC,
    token = LIFE,
    withStart = true,
  } = {}
) {
  const all = Array.from({ length: seconds }, (_, i) => pageOf(first + i));
  const bytes = new Uint8Array(Buffer.concat(all));
  const form = new FormData();
  form.append("pages", new File([bytes], "pages.bin"));
  form.append(
    "metadata",
    JSON.stringify({
      codec,
      pages: all.map((p, i) => ({
        index: first + i,
        length: p.length,
        ...(withStart && { startMs: from + i * SECOND }),
      })),
      sha256: sha256Hex(bytes),
    })
  );
  const res = await app.request(`/sources/${source}/pages/${first}`, {
    body: form,
    headers: { Authorization: `Bearer ${token}` },
    method: "PUT",
  });
  return res.status;
}

const live = () =>
  env.db
    .select()
    .from(conversations)
    .where(isNull(conversations.retiredAt))
    .all();
const jobsOf = (source: string) =>
  env.db
    .select()
    .from(transcriptionJobs)
    .where(eq(transcriptionJobs.sourceId, source))
    .all();

// The computer's blocks cut into jobs, and each heard as both people talking in turn.
async function transcribe({ at, audio, pages }: World) {
  await pages.run();
  await cut(env.db, audio, at.now, priceAdmission);
  for (const job of jobsOf(MAC).filter((j) => j.state !== "completed")) {
    env.db
      .update(transcriptionJobs)
      .set({ completedAt: new Date(at.now), state: "completed" })
      .where(eq(transcriptionJobs.id, job.id))
      .run();
    storeTranscript(env.db, job.id, [
      { ...turn("speaker_0", 1, 9), text: "I will send Nora the plan." },
      { ...turn("speaker_1", 10, 19), text: "Good, by Friday." },
    ]);
    rebuildTurns(env.db, job.id);
  }
  await pages.run();
  groupSource(env.db, MAC);
}

// The Pendant's job over [from, to), in its own conversation over the same time.
function pendantHeard(from: number, to: number, texts: string[]) {
  const jobId = seedTranscript(
    env.db,
    texts.map((text, i) => ({ ...turn("speaker_0", i * 10, i * 10 + 9), text }))
  );
  env.db
    .update(transcriptionJobs)
    .set({ sourceId: PENDANT })
    .where(eq(transcriptionJobs.id, jobId))
    .run();
  mapJob(env.db, jobId, [[from, to]]);
  const id = randomUUID();
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(to),
      captureStartedAt: new Date(from),
      closedAt: new Date(to),
      id,
      sourceId: PENDANT,
    })
    .run();
  return { id, jobId };
}
const mapOf = (from: number, to: number): JobMap => ({
  segments: [[from, to]],
  separatorMs: 400,
});

test("already-accepted computer raw_pages drain cleanly after upgrade, placed to the millisecond, and close by itself", async () => {
  const world = setup(T + 40 * SECOND);
  await seedStoredPages(world, 0, 25);
  await seedStoredPages(world, 0, 25);
  await seedStoredPages(world, 25, 35);
  world.at.now = T + 2 * MINUTE;
  await transcribe(world);
  expect(live()).toHaveLength(1);
  expect(live()[0]).toMatchObject({
    captureStartedAt: new Date(T),
    closedAt: null,
    kind: "conversation",
    sourceId: MAC,
  });
  const { turns } = feed(env.db, 0);
  expect(turns.map((t) => [t.conversationId, t.text, t.speaker.label])).toEqual(
    [
      [live()[0]?.id ?? "", "I will send Nora the plan.", "speaker_0"],
      [live()[0]?.id ?? "", "Good, by Friday.", "speaker_1"],
    ]
  );
  expect(turns[0]?.startAt).toBe(new Date(T + SECOND).toISOString());

  // Historical ingest read stays readable.
  const ingest = await world.app.request(`/sources/${MAC}/ingest`, {
    headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    method: "GET",
  });
  expect(ingest.status).toBe(200);

  // Nothing more ever comes for it: ten quiet minutes close it.
  world.at.now = Date.now() + 11 * MINUTE;
  await world.pages.run();
  expect(live().map((c) => c.closedAt !== null)).toEqual([true]);
});

test("the Pendant hearing it too: each turn stays in its own source's conversation, and no overlap is alarming", async () => {
  const world = setup(T + 40 * SECOND);
  const pendant = pendantHeard(T, T + 60 * SECOND, [
    "I will send Nora the plan.",
  ]);
  await seedStoredPages(world, 0, 60);
  world.at.now = T + 2 * MINUTE;
  await transcribe(world);
  const mac = live().find((c) => c.sourceId === MAC);
  const { turns } = feed(env.db, 0);
  const byId = (a: string, b: string) => a.localeCompare(b);
  expect(turns.map((t) => t.conversationId ?? "").sort(byId)).toEqual(
    [pendant.id, mac?.id ?? "", mac?.id ?? ""].sort(byId)
  );
  expect(archiveHealth(env.db)).toMatchObject({ overlaps: 0, strayTurns: 0 });
});

test("a computer's audio and the Pendant's never cover each other, whichever is transcribed first", async () => {
  const world = setup(T + 40 * SECOND);
  pendantHeard(T, T + 60 * SECOND, ["I will send Nora the plan."]);
  expect(bought(env.db, mapOf(T, T + 40 * SECOND), MAC)).toBe(false);
  env.reset();
  await seedStoredPages(world, 0, 60);
  world.at.now = T + 2 * MINUTE;
  await transcribe(world);
  expect(jobsOf(MAC)).toHaveLength(1);
  // The computer may have heard the caller alone: his own words are still transcribed.
  expect(bought(env.db, mapOf(T, T + 40 * SECOND), PENDANT)).toBe(false);
});

test("the phone's quiet range takes nothing out of a call", async () => {
  const world = setup(T + 40 * SECOND);
  for (const source of ["playback", "mac"]) {
    env.db
      .insert(quietRanges)
      .values({
        endedAt: new Date(T + 60 * SECOND),
        id: randomUUID(),
        source,
        startedAt: new Date(T),
      })
      .run();
  }
  await seedStoredPages(world, 0, 60);
  world.at.now = T + 2 * MINUTE;
  await transcribe(world);
  expect(live().map((c) => c.kind)).toEqual(["conversation"]);
  expect(feed(env.db, 0).turns.map((t) => t.text)).toEqual([
    "I will send Nora the plan.",
    "Good, by Friday.",
  ]);
});

test("two calls apart are two conversations, and a page that can't be read is a break, never a guess", async () => {
  const world = setup(Number.POSITIVE_INFINITY);
  await seedStoredPages(world, 0, 30);
  await seedStoredPages(world, 30, 30, { from: T + 20 * MINUTE });
  world.at.now = T + 25 * MINUTE;
  await world.pages.run();
  groupSource(env.db, MAC);
  expect(live().map((c) => c.captureStartedAt.getTime())).toEqual([
    T,
    T + 20 * MINUTE,
  ]);
  const page = pageOf(1);
  expect(computerPackets(page)).toHaveLength(50);
  expect(computerPackets(page.subarray(0, -1))).toBeNull();
  // Two frames in a packet, stereo, 60 ms: not a 20 ms mono packet.
  for (const toc of [TOC + 1, TOC + 4, 11 * 8]) {
    expect(computerPackets(new Uint8Array([0, 2, toc, 1]))).toBeNull();
  }
});

test("every write route refuses computer:* sources and Life token cannot upload pages", async () => {
  const world = setup(0);
  const deviceHeaders = { Authorization: `Bearer ${OWNER_TOKEN}` };
  const lifeHeaders = { Authorization: `Bearer ${LIFE}` };
  const refused = [
    await upload(world, 0, 1, { codec: "computer", source: MAC, token: LIFE }),
    await upload(world, 0, 1, {
      codec: "computer",
      source: MAC,
      token: OWNER_TOKEN,
    }),
    await upload(world, 0, 1, {
      codec: "omi",
      source: MAC,
      token: OWNER_TOKEN,
    }),
    await upload(world, 0, 1, {
      codec: "limitless",
      source: MAC,
      token: OWNER_TOKEN,
    }),
    await upload(world, 0, 1, {
      codec: "computer",
      source: PENDANT,
      token: OWNER_TOKEN,
    }),
    await upload(world, 0, 1, { codec: "omi", source: PENDANT, token: LIFE }),
  ];
  expect(refused).toEqual([403, 400, 400, 400, 400, 403]);

  const jsonReq = (path: string, method: "POST" | "PUT", body: unknown) =>
    world.app.request(path, {
      body: JSON.stringify(body),
      headers: { ...deviceHeaders, "Content-Type": "application/json" },
      method,
    });
  const speechForm = new FormData();
  speechForm.append("audio", new File([new Uint8Array([1, 2, 3])], "a.ogg"));
  speechForm.append("metadata", "{}");
  const speech = await world.app.request(`/sources/${MAC}/speech/0`, {
    body: speechForm,
    headers: deviceHeaders,
    method: "PUT",
  });
  const timeline = await jsonReq(`/sources/${MAC}/timeline`, "PUT", {
    heardThrough: new Date(T).toISOString(),
    sentThrough: new Date(T).toISOString(),
    spans: [],
  });
  const wake = await jsonReq(`/sources/${MAC}/wakes`, "POST", {
    end: new Date(T + SECOND).toISOString(),
    start: new Date(T).toISOString(),
  });
  const wakeEnd = await jsonReq(`/sources/${MAC}/wakes/speech-end`, "POST", {
    speechEnd: new Date(T + 2 * SECOND).toISOString(),
    start: new Date(T).toISOString(),
  });
  const press = await jsonReq(`/sources/${MAC}/presses`, "POST", {
    id: randomUUID(),
    pressedAt: new Date(T).toISOString(),
  });
  const packBytes = new Uint8Array([1, 2, 3]);
  const pack = await world.app.request(`/backup/packs/${MAC}/p1.pack`, {
    body: packBytes,
    headers: {
      ...deviceHeaders,
      "X-Content-Sha256": sha256Hex(packBytes),
    },
    method: "PUT",
  });
  const sourceDb = await world.app.request(`/backup/source-db/${MAC}`, {
    body: packBytes,
    headers: {
      ...deviceHeaders,
      "X-Content-Sha256": sha256Hex(packBytes),
    },
    method: "PUT",
  });
  const lifeTimeline = await world.app.request(`/sources/${MAC}/timeline`, {
    headers: lifeHeaders,
    method: "PUT",
  });

  expect(
    [speech, timeline, wake, wakeEnd, press, pack, sourceDb, lifeTimeline].map(
      (r) => r.status
    )
  ).toEqual([400, 400, 400, 400, 400, 400, 400, 403]);
  expect(env.db.select().from(sources).all()).toEqual([]);
  expect(env.db.select().from(speechFragments).all()).toEqual([]);
});
