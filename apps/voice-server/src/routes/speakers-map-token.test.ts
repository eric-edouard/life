import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { transcriptionJobs } from "@voice/db/schema";
import { eq } from "drizzle-orm";

import {
  OWNER_TOKEN,
  seedConversation,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import type { QueueCache } from "../naming/index";
import { services } from "../services";
import { memoryAudioStore } from "../store/index";

let env: ReturnType<typeof testDb>;
beforeAll(() => {
  env = testDb();
});
beforeEach(() => {
  env.reset();
});
afterAll(() => {
  env.drop();
});

test("MAP_TOKEN enforces cached voice map membership on /naming-queue/answer and /transcripts/{jobId}/audio", async () => {
  const audio = memoryAudioStore();
  const { id: onConvId, jobId: onMapJobId } = seedConversation(env.db, [
    { end: 10, speakerId: "on_spk", start: 0, text: "On-map voice turn" },
    { end: 20, speakerId: "off_label", start: 11, text: "Off-map label turn" },
  ]);
  const { jobId: offMapJobId } = seedConversation(env.db, [
    { end: 10, speakerId: "off_spk", start: 0, text: "Off-map job turn" },
  ]);
  const { id: noAudioConvId, jobId: clipNoAudioJobId } = seedConversation(
    env.db,
    [{ end: 10, speakerId: "old_spk", start: 0, text: "Pre-audio-store turn" }]
  );

  const onAudioBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3]);
  const offAudioBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 4, 5, 6]);
  const noAudioBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 7, 8, 9]);
  const attachAudio = async (jobId: string, bytes: Uint8Array) => {
    const key = `jobs/${jobId}.ogg`;
    await audio.put(key, bytes, sha256Hex(bytes));
    env.db
      .update(transcriptionJobs)
      .set({ objectKey: key })
      .where(eq(transcriptionJobs.id, jobId))
      .run();
  };
  await attachAudio(onMapJobId, onAudioBytes);
  await attachAudio(offMapJobId, offAudioBytes);
  await attachAudio(clipNoAudioJobId, noAudioBytes);

  const cachedMap: NonNullable<ReturnType<QueueCache["map"]>> = {
    candidateThreshold: 0.6,
    cards: [
      {
        clips: [
          {
            at: "2026-10-01T02:00:00.000Z",
            audio: { end: 10, jobId: onMapJobId, start: 0 },
            conversationId: onConvId,
            jobId: onMapJobId,
            personId: null,
            speakerLabel: "on_spk",
            text: "On-map voice turn",
            turnIndex: 0,
            until: "2026-10-01T02:00:10.000Z",
            words: [],
          },
          {
            at: "2026-10-01T02:00:00.000Z",
            audio: null,
            conversationId: noAudioConvId,
            jobId: clipNoAudioJobId,
            personId: null,
            speakerLabel: "old_spk",
            text: "Pre-audio-store turn",
            turnIndex: 0,
            until: "2026-10-01T02:00:10.000Z",
            words: [],
          },
        ],
        conversations: 1,
        evidence: [],
        exchanges: 10,
        id: "card-1",
        isLikely: false,
        kind: "new_person",
        likely: [],
        name: null,
        personId: null,
        scope: "speaker",
        seconds: 60,
        voices: [
          {
            conversationId: onConvId,
            jobId: onMapJobId,
            speakerLabel: "on_spk",
          },
        ],
        words: 300,
      },
    ],
    models: [],
    people: [],
  };

  let currentMap: ReturnType<QueueCache["map"]> = cachedMap;
  const app = createApp(
    services(
      testConfig("http://localhost:1", {
        LIFE_TOKEN_HASH: sha256Hex("life"),
        MAP_TOKEN_HASH: sha256Hex("map"),
      }),
      env.db,
      {
        audio,
        intelligence: null,
        queue: {
          items: () => [],
          likeness: () => [],
          map: () => currentMap,
        },
        speakerUpkeep: { nightly: () => null, soon: () => undefined },
      }
    )
  );

  const postAnswer = (
    token: string,
    voices: { jobId: string; speakerLabel: string }[],
    kind: "media" | "not_relevant" | "stranger" = "stranger"
  ) =>
    app.request("/naming-queue/answer", {
      body: JSON.stringify({ answer: { kind }, voices }),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    });

  const getAudio = (token: string, jobId: string) =>
    app.request(`/transcripts/${jobId}/audio`, {
      headers: { Authorization: `Bearer ${token}` },
    });

  // (b) map token + off-map answer -> 403 with zero writes (both off-map job and off-map label).
  const beforeRefusals = env.db.$client.serialize();
  expect(
    (await postAnswer("map", [{ jobId: offMapJobId, speakerLabel: "off_spk" }]))
      .status
  ).toBe(403);
  expect(
    (
      await postAnswer("map", [
        { jobId: onMapJobId, speakerLabel: "off_label" },
      ])
    ).status
  ).toBe(403);

  // (d) map token + mixed on/off-map batch -> 403 with zero DB writes.
  expect(
    (
      await postAnswer("map", [
        { jobId: onMapJobId, speakerLabel: "on_spk" },
        { jobId: offMapJobId, speakerLabel: "off_spk" },
      ])
    ).status
  ).toBe(403);
  expect(env.db.$client.serialize()).toEqual(beforeRefusals);

  // (c) map token + missing cached map -> 403 with zero writes.
  currentMap = null;
  expect(
    (await postAnswer("map", [{ jobId: onMapJobId, speakerLabel: "on_spk" }]))
      .status
  ).toBe(403);
  expect(env.db.$client.serialize()).toEqual(beforeRefusals);

  // (e) map token + missing map audio -> 403; on-map audio -> 200; off-map & null-audio clip -> 403.
  expect((await getAudio("map", onMapJobId)).status).toBe(403);
  currentMap = cachedMap;
  const mapAudioRes = await getAudio("map", onMapJobId);
  expect(mapAudioRes.status).toBe(200);
  expect(new Uint8Array(await mapAudioRes.arrayBuffer())).toEqual(onAudioBytes);
  expect((await getAudio("map", offMapJobId)).status).toBe(403);
  expect((await getAudio("map", clipNoAudioJobId)).status).toBe(403);

  // (a) map token + on-map answer -> 200.
  expect(
    (await postAnswer("map", [{ jobId: onMapJobId, speakerLabel: "on_spk" }]))
      .status
  ).toBe(200);

  // (f) full token + off-map answer/audio -> 200 (even when cached map is missing).
  currentMap = null;
  expect(
    (
      await postAnswer(OWNER_TOKEN, [
        { jobId: offMapJobId, speakerLabel: "off_spk" },
      ])
    ).status
  ).toBe(200);
  const ownerAudioRes = await getAudio(OWNER_TOKEN, offMapJobId);
  expect(ownerAudioRes.status).toBe(200);
  expect(new Uint8Array(await ownerAudioRes.arrayBuffer())).toEqual(
    offAudioBytes
  );

  // (g) life token + audio -> 403 (even when cached map includes the job).
  currentMap = cachedMap;
  expect((await getAudio("life", onMapJobId)).status).toBe(403);
  expect((await getAudio("life", offMapJobId)).status).toBe(403);
});
