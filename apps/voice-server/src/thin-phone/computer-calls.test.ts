// A computer's calls (`computer:` sources): one made-up call, both sides in one track, from the upload to the feed.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { sha256Hex } from "@life/server/src/core/hash";
import type { JobMap } from "@voice/db/schema";
import {
  conversations,
  quietRanges,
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
import { bought } from "../store/jobs";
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

test("a two-sided call is one conversation, both sides once, placed to the millisecond, and it closes by itself", async () => {
  const world = setup(T + 40 * SECOND);
  expect(await upload(world, 0, 25)).toBe(200);
  // The upload cut off and sent again, as after a crash: nothing twice.
  expect(await upload(world, 0, 25)).toBe(200);
  expect(await upload(world, 25, 35)).toBe(200);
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
  await upload(world, 0, 60);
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

test("a computer's transcript covers the Pendant's fragment, never the other way round", async () => {
  const world = setup(T + 40 * SECOND);
  // The Pendant bought first: the computer's fragment is still bought.
  pendantHeard(T, T + 60 * SECOND, ["I will send Nora the plan."]);
  expect(bought(env.db, mapOf(T, T + 40 * SECOND), MAC)).toBe(false);
  // The computer's audio is in but not transcribed: the Pendant's fragment is bought, no word is at risk.
  env.reset();
  await upload(world, 0, 60);
  await world.pages.run();
  world.at.now = T + 2 * MINUTE;
  await cut(env.db, world.audio, world.at.now, priceAdmission);
  expect(jobsOf(MAC)).toHaveLength(1);
  expect(bought(env.db, mapOf(T, T + 40 * SECOND), PENDANT)).toBe(false);
  await transcribe(world);
  expect(bought(env.db, mapOf(T, T + 40 * SECOND), PENDANT)).toBe(true);
  // Any of it said beside the call is still bought: before it, after it, or a second the call never reached.
  for (const [from, to] of [
    [-30, 40],
    [-3, 40],
    [-1.5, 0.2],
  ] as const) {
    expect(
      bought(env.db, mapOf(T + from * SECOND, T + to * SECOND), PENDANT)
    ).toBe(false);
  }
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
  await upload(world, 0, 60);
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
  await upload(world, 0, 30);
  await upload(world, 30, 30, { from: T + 20 * MINUTE });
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

test("Life's token uploads a computer's sound alone", async () => {
  const world = setup(0);
  const refused = [
    await upload(world, 0, 1, { source: PENDANT }),
    await upload(world, 0, 1, { codec: "omi", source: PENDANT }),
    await upload(world, 0, 1, { codec: "omi" }),
    await upload(world, 0, 1, { withStart: false }),
    await upload(world, 0, 1, { source: PENDANT, token: OWNER_TOKEN }),
  ];
  expect(refused).toEqual([403, 403, 400, 400, 400]);
  expect(env.db.select().from(sources).all()).toEqual([]);
  expect(env.db.select().from(speechFragments).all()).toEqual([]);
  expect(await upload(world, 0, 1)).toBe(200);
  const timeline = await world.app.request(`/sources/${MAC}/timeline`, {
    headers: { Authorization: `Bearer ${LIFE}` },
    method: "PUT",
  });
  expect(timeline.status).toBe(403);
});
