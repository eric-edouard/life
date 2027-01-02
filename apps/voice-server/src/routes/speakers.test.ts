import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { sha256Hex } from "@life/server/src/core/hash";
import {
  intelligenceRuns,
  people,
  speakerAssignments,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { z } from "zod";

import {
  OWNER_TOKEN,
  seedConversation,
  seedTranscript,
  storedResult,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import { PROMPT_VERSION } from "../intelligence/voices-call";
import { services } from "../services";
import { rankPeople } from "../speakers/decide";
import { readProfiles } from "../speakers/profiles";
import { addQuietRange } from "../store/audio/quiet-ranges";
import { strangerRows } from "../store/people/profiles";
import { loadTurns } from "../transcribe/transcript";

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

const server = () =>
  createApp(
    services(
      testConfig("http://localhost:1", {
        READ_TOKEN_HASH: sha256Hex("reader"),
      }),
      env.db,
      { intelligence: null }
    )
  );
const span = (to = "2026-10-01T03:00:00Z") =>
  `/speakers/voices?from=2026-10-01T02:00:00Z&to=${to}`;
const get = (path: string, token?: string) =>
  server().request(path, {
    headers:
      token !== undefined && token !== ""
        ? { Authorization: `Bearer ${token}` }
        : {},
  });

// A person with one evidence clip per [conversation, embedding].
function person(name: string, clips: [string, number[]][]) {
  const id = randomUUID();
  env.db.insert(people).values({ id, name }).run();
  const jobId = seedTranscript(env.db, []);
  for (const [turnIndex, [conversationId, embedding]] of clips.entries()) {
    const sample = env.db
      .insert(voiceSamples)
      .values({
        conversationId,
        durationSeconds: 10,
        embedding,
        jobId,
        modelId: "m",
        modelRevision: "r",
        speakerLabel: "x",
        turnIndex,
      })
      .returning()
      .get();
    env.db
      .insert(voiceProfiles)
      .values({ personId: id, sampleId: sample.id })
      .run();
  }
  return id;
}

function seed() {
  const conversation = randomUUID();
  const near = person("Near", [[randomUUID(), [0.1, 1, 0]]]);
  // The span's own conversation holds a perfect match for the voice; nobody else holds a clip of them.
  const own = person("Own", [[conversation, [0, 1, 0]]]);
  const turn = (speakerId: string, i: number) => ({
    end: i * 10 + 9,
    speakerId,
    start: i * 10,
    text: `made-up words ${i}`,
  });
  const { jobId } = seedConversation(
    env.db,
    ["a", "b", "c", "c", "d", "e", "f"].map(turn),
    { id: conversation }
  );
  env.db
    .insert(voiceSamples)
    .values(
      [2, 3].map((turnIndex) => ({
        conversationId: conversation,
        durationSeconds: 5,
        embedding: [0, 1, 0],
        jobId,
        modelId: "m",
        modelRevision: "r",
        speakerLabel: "c",
        turnIndex,
      }))
    )
    .run();
  const row = (
    speakerLabel: string,
    status: "person" | "unknown" | "not_relevant" | "stranger",
    source: "owner" | "recognized",
    personId: string | null,
    mixed = false
  ) => ({ jobId, mixed, personId, source, speakerLabel, status });
  env.db
    .insert(speakerAssignments)
    .values([
      row("a", "person", "owner", own),
      row("b", "person", "recognized", near),
      row("e", "not_relevant", "owner", null),
      row("f", "unknown", "owner", null, true),
      row("d", "stranger", "recognized", null),
    ])
    .run();
  return { jobId, near, own };
}

test("each label says who answered it, its status and whom it sounds like, never itself", async () => {
  const { jobId, near, own } = seed();
  const res = await get(span(), "reader");
  expect(res.status).toBe(200);
  const rows = z
    .array(
      z.object({
        basis: z.string().nullable(),
        jobId: z.string(),
        likeness: z.array(
          z.object({ personId: z.string(), score: z.number() })
        ),
        mixed: z.boolean(),
        personId: z.string().nullable(),
        speakerLabel: z.string(),
        status: z.string().nullable(),
      })
    )
    .parse(await res.json());
  const by = Object.fromEntries(rows.map((r) => [r.speakerLabel, r]));
  expect(rows.map((r) => r.speakerLabel).sort()).toEqual([
    "a",
    "b",
    "c",
    "d",
    "e",
    "f",
  ]);
  expect(rows.every((r) => r.jobId === jobId)).toBe(true);
  expect(by.a).toMatchObject({
    basis: "owner",
    personId: own,
    status: "person",
  });
  expect(by.b).toMatchObject({ basis: "recognized", personId: near });
  expect(by.e).toMatchObject({
    basis: "owner",
    personId: null,
    status: "not_relevant",
  });
  expect(by.d).toMatchObject({
    basis: null,
    personId: null,
    status: "stranger",
  });
  expect(by.f).toMatchObject({ basis: "owner", mixed: true });
  expect(by.a?.mixed).toBe(false);
  // Unnamed: with a vector it has a likeness, without one it has none.
  expect(by.c).toMatchObject({ basis: null, personId: null, status: null });
  expect(by.c?.likeness.map((l) => l.personId)).toEqual([near]);
  expect(by.d?.likeness).toEqual([]);
  // Judged with the span's own exemplars, the other person would match perfectly.
  const all = readProfiles(env.db).get("m@r")?.people ?? [];
  expect(rankPeople([0, 1, 0], all)[0]?.personId).toBe(own);
});

test("a span over 24 hours or a malformed instant is refused, and so is a missing token", async () => {
  seed();
  expect((await get(span("2026-10-02T02:00:01Z"), "reader")).status).toBe(400);
  expect((await get(span("2026-10-02T02:00:00Z"), "reader")).status).toBe(200);
  expect((await get(span("soon"), "reader")).status).toBe(400);
  expect((await get(span("2026-10-01T01:00:00Z"), "reader")).status).toBe(400);
  expect((await get(span())).status).toBe(401);
  expect((await get(span(), "nobody")).status).toBe(401);
  expect((await get(span(), OWNER_TOKEN)).status).toBe(200);
  expect(
    z.array(z.unknown()).parse(await (await get(span(), "reader")).json())
      .length
  ).toBeGreaterThan(0);
});

test("a span with no turns answers nothing, and the call writes nothing", async () => {
  const before = env.db.$client.serialize();
  seed();
  const seeded = env.db.$client.serialize();
  const empty = await get(
    "/speakers/voices?from=2026-11-01T00:00:00Z&to=2026-11-01T01:00:00Z",
    "reader"
  );
  expect(await empty.json()).toEqual([]);
  await get(span(), "reader");
  expect(env.db.$client.serialize()).toEqual(seeded);
  expect(seeded).not.toEqual(before);
});

test("a turn's clip is cut as a card's is, for one a client quotes; a turn nobody holds is 404", async () => {
  const { id, jobId } = seedConversation(env.db, [
    { end: 12, speakerId: "a", start: 0, text: "Ask Bastien about tiles" },
  ]);
  const res = await get(`/turns/clip?jobId=${jobId}&turnIndex=0`, OWNER_TOKEN);
  expect(res.status).toBe(200);
  const clip = z
    .looseObject({ conversationId: z.string(), text: z.string() })
    .parse(await res.json());
  expect(clip.conversationId).toBe(id);
  expect(clip).toHaveProperty("words");
  expect(
    (await get(`/turns/clip?jobId=${jobId}&turnIndex=9`, OWNER_TOKEN)).status
  ).toBe(404);
});

test("S5 naming-queue answers keep stranger, media, and not_relevant distinct end to end", async () => {
  const app = server();
  const { id: conversationId, jobId } = seedConversation(env.db, [
    {
      end: 10,
      speakerId: "stranger_spk",
      start: 0,
      text: "Excuse me, is this seat free?",
    },
    {
      end: 20,
      speakerId: "media_spk",
      start: 11,
      text: "And now the evening news bulletin",
    },
    {
      end: 30,
      speakerId: "not_rel_spk",
      start: 21,
      text: "Order twelve at the counter",
    },
  ]);

  // Give all three speakers voice samples so strangerRows can prove only `stranger` becomes a stranger reference.
  env.db
    .insert(voiceSamples)
    .values([
      {
        conversationId,
        durationSeconds: 8,
        embedding: [1, 0, 0],
        jobId,
        modelId: "m",
        modelRevision: "r",
        speakerLabel: "stranger_spk",
        turnIndex: 0,
      },
      {
        conversationId,
        durationSeconds: 8,
        embedding: [0, 1, 0],
        jobId,
        modelId: "m",
        modelRevision: "r",
        speakerLabel: "media_spk",
        turnIndex: 1,
      },
      {
        conversationId,
        durationSeconds: 8,
        embedding: [0, 0, 1],
        jobId,
        modelId: "m",
        modelRevision: "r",
        speakerLabel: "not_rel_spk",
        turnIndex: 2,
      },
    ])
    .run();

  const postAnswer = (
    speakerLabel: string,
    kind: "stranger" | "media" | "not_relevant"
  ) =>
    app.request("/naming-queue/answer", {
      body: JSON.stringify({
        answer: { kind },
        voices: [{ jobId, speakerLabel }],
      }),
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    });

  expect((await postAnswer("stranger_spk", "stranger")).status).toBe(200);
  expect((await postAnswer("media_spk", "media")).status).toBe(200);
  expect((await postAnswer("not_rel_spk", "not_relevant")).status).toBe(200);

  // 1. GET /speakers/voices keeps all three stored statuses distinct with owner basis.
  const voicesRes = await app.request(span(), {
    headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
  });
  expect(voicesRes.status).toBe(200);
  const voiceRows = z
    .array(
      z.object({
        basis: z.string().nullable(),
        speakerLabel: z.string(),
        status: z.string().nullable(),
      })
    )
    .parse(await voicesRes.json());
  const byLabel = new Map(voiceRows.map((r) => [r.speakerLabel, r]));
  expect(byLabel.get("stranger_spk")).toMatchObject({
    basis: "owner",
    status: "unknown",
  });
  expect(byLabel.get("media_spk")).toMatchObject({
    basis: "owner",
    status: "media",
  });
  expect(byLabel.get("not_rel_spk")).toMatchObject({
    basis: "owner",
    status: "not_relevant",
  });

  // 2. GET /naming-queue drops all three answered voices (never asked again).
  const queueRes = await app.request("/naming-queue", {
    headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
  });
  expect(queueRes.status).toBe(200);
  const remaining = z
    .array(
      z.object({
        voices: z.array(
          z.object({ jobId: z.string(), speakerLabel: z.string() })
        ),
      })
    )
    .parse(await queueRes.json());
  expect(
    remaining.flatMap((i) => i.voices).filter((v) => v.jobId === jobId)
  ).toEqual([]);

  // 3. `not_relevant` is never a stranger: only `stranger_spk` supplies stranger references.
  const strangers = strangerRows(env.db);
  expect(strangers.map((s) => s.embedding)).toEqual([[1, 0, 0]]);

  // 4. "TV or video" (`media`) removes that speech from his conversations, while stranger and not_relevant stay.
  const loaded = loadTurns(env.db, conversationId);
  expect(loaded?.turns.map((t) => t.speakerLabel)).toEqual([
    "stranger_spk",
    "not_rel_spk",
  ]);
});

test("clips[].before exposes the immediately preceding turn on /turns/clip and /naming-queue, omitting media and quiet-hidden speech", async () => {
  const paulId = randomUUID();
  const ownerId = randomUUID();
  env.db
    .insert(people)
    .values([
      { id: paulId, name: "Paul" },
      { id: ownerId, isOwner: true, name: "Avery" },
    ])
    .run();

  const { id: convId, jobId } = seedConversation(
    env.db,
    [
      {
        end: 8,
        speakerId: "paul_spk",
        start: 0,
        text: "Hey Claire, can you send the file?",
      },
      {
        end: 16,
        speakerId: "claire_spk",
        start: 9,
        text: "Sure, I will send it tonight.",
      },
      {
        end: 24,
        speakerId: "owner_spk",
        start: 17,
        text: "Thanks Claire, appreciate it.",
      },
      {
        end: 32,
        speakerId: "claire_spk",
        start: 25,
        text: "No problem at all.",
      },
      {
        end: 40,
        speakerId: "unnamed_spk",
        start: 33,
        text: "Anyone want coffee?",
      },
      {
        end: 48,
        speakerId: "claire_spk",
        start: 41,
        text: "Yes please, black coffee.",
      },
      {
        end: 56,
        speakerId: "tv_spk",
        start: 49,
        text: "And now the evening news bulletin.",
      },
      {
        end: 64,
        speakerId: "claire_spk",
        start: 57,
        text: "Can you turn the volume down?",
      },
      {
        end: 72,
        speakerId: "owner_spk",
        start: 65,
        text: "Secret dictation note.",
      },
      {
        end: 80,
        speakerId: "claire_spk",
        start: 73,
        text: "See you tomorrow morning.",
      },
      // Turn 10: same speaker label as turn 9 -> omitted.
      {
        end: 88,
        speakerId: "claire_spk",
        start: 82,
        text: "Also I will bring the keys.",
      },
      // Turn 11: gap of 52 s after turn 10 (140 - 88 > 45 s) -> omitted.
      {
        end: 148,
        speakerId: "paul_spk",
        start: 140,
        text: "Still here?",
      },
      // Turn 12: different label (`paul_spk_2`) assigned to the same person (`paulId`) -> omitted.
      {
        end: 156,
        speakerId: "paul_spk_2",
        start: 150,
        text: "Good, let's head out.",
      },
    ],
    { ms: 200_000 }
  );

  env.db
    .insert(speakerAssignments)
    .values([
      {
        jobId,
        personId: paulId,
        source: "owner",
        speakerLabel: "paul_spk",
        status: "person",
      },
      {
        jobId,
        personId: paulId,
        source: "owner",
        speakerLabel: "paul_spk_2",
        status: "person",
      },
      {
        jobId,
        personId: ownerId,
        source: "owner",
        speakerLabel: "owner_spk",
        status: "person",
      },
      {
        jobId,
        personId: null,
        source: "owner",
        speakerLabel: "tv_spk",
        status: "media",
      },
    ])
    .run();

  // `loadTurns` stays lean and never computes `before`.
  const loaded = loadTurns(env.db, convId);
  expect(loaded?.turns.every((t) => !("before" in t))).toBe(true);

  // Hide turn 8 ("Secret dictation note.") in a quiet range (2026-10-01T02:01:04Z..02:01:13Z).
  const baseMs = Date.parse("2026-10-01T02:00:00.000Z");
  addQuietRange(env.db, {
    endedAt: new Date(baseMs + 73_000).toISOString(),
    id: randomUUID(),
    source: "mac",
    startedAt: new Date(baseMs + 64_000).toISOString(),
  });

  const clipSchema = z.object({
    before: z
      .strictObject({
        at: z.string(),
        jobId: z.string(),
        personId: z.string().nullable(),
        text: z.string(),
        turnIndex: z.number(),
      })
      .nullable()
      .optional(),
    text: z.string(),
  });
  const clipAt = async (turnIndex: number) => {
    const res = await get(
      `/turns/clip?jobId=${jobId}&turnIndex=${turnIndex}`,
      OWNER_TOKEN
    );
    expect(res.status).toBe(200);
    return clipSchema.parse(await res.json());
  };

  // Turn 0 has no preceding turn.
  expect((await clipAt(0)).before).toBeUndefined();

  // Turn 1 follows Paul -> IDs only (personId: paulId, no display label).
  expect((await clipAt(1)).before).toEqual({
    at: new Date(baseMs).toISOString(),
    jobId,
    personId: paulId,
    text: "Hey Claire, can you send the file?",
    turnIndex: 0,
  });

  // Turn 3 follows the owner -> IDs only (personId: ownerId; Life decides "You").
  expect((await clipAt(3)).before).toEqual({
    at: new Date(baseMs + 17_000).toISOString(),
    jobId,
    personId: ownerId,
    text: "Thanks Claire, appreciate it.",
    turnIndex: 2,
  });

  // Turn 5 follows an unnamed speaker -> personId: null.
  expect((await clipAt(5)).before).toEqual({
    at: new Date(baseMs + 33_000).toISOString(),
    jobId,
    personId: null,
    text: "Anyone want coffee?",
    turnIndex: 4,
  });

  // Turn 7 follows a media/TV speaker -> omitted (never leaks TV speech and never skips back to turn 5).
  expect((await clipAt(7)).before).toBeUndefined();

  // Turn 9 follows a quiet-hidden dictation turn -> omitted.
  expect((await clipAt(9)).before).toBeUndefined();

  // Turn 10 follows the same voice (`claire_spk`) -> omitted.
  expect((await clipAt(10)).before).toBeUndefined();

  // Turn 11 follows a >45 s gap (52 s after turn 10) -> omitted.
  expect((await clipAt(11)).before).toBeUndefined();

  // Turn 12 follows the same assigned person (`paulId`, different label) -> omitted.
  expect((await clipAt(12)).before).toBeUndefined();

  // Also verify GET /naming-queue carries `before` through its Clip contract by seeding a >300-word clip turn.
  const longWords = Array.from({ length: 300 }, (_, i) => ({
    end: 9 + (i + 1) * 0.03,
    logprob: null,
    spacing: " ",
    speakerId: "claire_q",
    start: 9 + i * 0.03,
    text: "word",
  }));
  const queueBaseMs = Date.parse("2026-10-01T04:00:00.000Z");
  const { id: queueConvId, jobId: queueJobId } = seedConversation(
    env.db,
    [
      {
        end: 8,
        speakerId: "paul_q",
        start: 0,
        text: "Hey Claire, can you send the file?",
      },
      {
        end: 18,
        speakerId: "claire_q",
        start: 9,
        text: "Sure, I will send it tonight.",
      },
    ],
    {
      at: queueBaseMs,
      words: [
        {
          end: 8,
          logprob: null,
          spacing: " ",
          speakerId: "paul_q",
          start: 0,
          text: "Hey Claire, can you send the file?",
        },
        ...longWords,
      ],
    }
  );
  env.db
    .insert(speakerAssignments)
    .values({
      jobId: queueJobId,
      personId: paulId,
      source: "owner",
      speakerLabel: "paul_q",
      status: "person",
    })
    .run();
  env.db
    .insert(intelligenceRuns)
    .values({
      conversationId: queueConvId,
      model: "claude-sonnet-5-5",
      promptVersion: PROMPT_VERSION,
      provider: "claude-code",
      result: storedResult(0, 1),
      state: "valid",
      turns: [0, 1].map((turnIndex) => ({
        capturedAt: null,
        jobId: queueJobId,
        turnIndex,
      })),
    })
    .run();
  env.db
    .insert(voiceSamples)
    .values({
      conversationId: queueConvId,
      durationSeconds: 9,
      embedding: [0, 1, 0],
      jobId: queueJobId,
      modelId: "m",
      modelRevision: "r",
      speakerLabel: "claire_q",
      turnIndex: 1,
    })
    .run();
  const queueRes = await get(`/naming-queue?jobs=${queueJobId}`, OWNER_TOKEN);
  expect(queueRes.status).toBe(200);
  const queueItems = z
    .array(
      z.object({
        clips: z.array(clipSchema),
        voices: z.array(
          z.object({ jobId: z.string(), speakerLabel: z.string() })
        ),
      })
    )
    .parse(await queueRes.json());
  const claireCard = queueItems.find((item) =>
    item.voices.some(
      (v) => v.jobId === queueJobId && v.speakerLabel === "claire_q"
    )
  );
  expect(claireCard?.clips[0]?.before).toEqual({
    at: new Date(queueBaseMs).toISOString(),
    jobId: queueJobId,
    personId: paulId,
    text: "Hey Claire, can you send the file?",
    turnIndex: 0,
  });
});
