import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { sha256Hex } from "@life/server/src/core/hash";
import type { Turn } from "@voice/db/schema";
import {
  chapters,
  conversations,
  intelligenceRuns,
  people,
  speakerAssignments,
} from "@voice/db/schema";
import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  OWNER_TOKEN,
  seedConversation,
  storedResult,
  testConfig,
  testDb,
} from "../../test-support/testing";
import { createApp } from "../app";
import {
  LAST_SUMMARY_VERSION,
  PROMPT_VERSION,
} from "../intelligence/voices-call";
import { storeHistory } from "../phone/location";
import { services } from "../services";
import { assign } from "../speakers/owner-actions";
import { addQuietRange } from "../store/audio/quiet-ranges";
import { latestSeq, logChange } from "../store/housekeeping/change-log";
import { feed, parseCursor } from "./feed";

let env: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof createApp>;

beforeAll(() => {
  env = testDb();
  app = createApp(
    services(testConfig("http://localhost:1"), env.db, {
      intelligence: null,
      search: null,
    })
  );
});
afterAll(() => {
  env.drop();
});
beforeEach(() => {
  env.reset();
});

const start = Date.parse("2026-10-01T02:00:00Z");
const said: Turn[] = [
  { end: 4, speakerId: "speaker_0", start: 0, text: "Remember the plumber." },
  { end: 9, speakerId: "speaker_1", start: 5, text: "Monday at nine." },
];

// A conversation of one transcribed job, its turns built (turns.ts) and logged.
function conversation(at = start) {
  const seeded = seedConversation(env.db, said, { at, ms: 60_000 });
  env.db.transaction((tx) => logChange(tx, "conversation", seeded.id));
  return seeded;
}

const ChangesResponse = z.looseObject({
  cursor: z.string(),
  quietRanges: z.array(z.unknown()),
  turns: z.array(
    z.looseObject({
      speaker: z.looseObject({
        basis: z.string().nullable(),
        isNoOne: z.boolean(),
        isOwner: z.boolean(),
        personName: z.string().nullable(),
      }),
      turnIndex: z.number(),
    })
  ),
});

const get = async (query: string) => {
  const res = await app.request(`/changes?${query}`, {
    headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
  });
  expect(res.status).toBe(200);
  return ChangesResponse.parse(await res.json());
};

test("voice-reader-route-contract: paging across commits never skips a seq or sees rolled-back writes", () => {
  const ids = Array.from({ length: 60 }, () => randomUUID());
  for (const id of ids.slice(0, 30)) {
    env.db.transaction((tx) => logChange(tx, "person", id));
  }
  expect(() =>
    env.db.transaction((tx) => {
      logChange(tx, "person", "rolled-back");
      throw new Error("injected rollback");
    })
  ).toThrow("injected rollback");
  const seen = new Set<string>();
  let cursor = 0;
  for (let pageIndex = 0; pageIndex < 21; pageIndex += 1) {
    if (pageIndex === 3) {
      for (const id of ids.slice(30)) {
        env.db.transaction((tx) => logChange(tx, "person", id));
      }
    }
    const page = feed(env.db, cursor, 3);
    expect(Number(page.cursor)).toBeGreaterThanOrEqual(cursor);
    for (const row of page.removed) {
      expect(seen.has(row.ref)).toBe(false);
      seen.add(row.ref);
    }
    cursor = Number(page.cursor);
  }
  expect([...seen].sort()).toEqual(ids.sort());
  expect(cursor).toBe(latestSeq(env.db));
});

test("turns come with their conversation, and again with a newer seq when revised", () => {
  const { id, jobId } = conversation();
  const first = feed(env.db, 0);
  expect(first.conversations.map((c) => c.id)).toEqual([id]);
  expect(first.conversations[0]).toMatchObject({
    kind: "conversation",
    retired: null,
    startAt: new Date(start).toISOString(),
    state: "transcribed",
  });
  expect(
    first.turns.map((t) => [t.turnIndex, t.text, t.conversationId])
  ).toEqual([
    [0, "Remember the plumber.", id],
    [1, "Monday at nine.", id],
  ]);
  expect(first.turns[0]?.speaker).toEqual({
    basis: null,
    displayName: "Speaker 1",
    isNoOne: false,
    isOwner: false,
    label: "speaker_0",
    personId: null,
    personName: null,
  });

  const named = assign(env.db, {
    jobId,
    speakerLabel: "speaker_1",
    target: { id: randomUUID(), kind: "new", name: "Marie-Jo" },
    turnIndex: null,
  });
  expect(Array.isArray(named)).toBe(true);
  const next = feed(env.db, Number(first.cursor));
  expect(Number(next.cursor)).toBeGreaterThan(Number(first.cursor));
  const revised = next.turns.find((t) => t.turnIndex === 1);
  expect(revised?.jobId).toBe(jobId);
  expect(revised?.speaker.personName).toBe("Marie-Jo");
  expect(next.people.map((p) => p.name)).toEqual(["Marie-Jo"]);
});

test("dictation and media are hidden in the turns' text", () => {
  const { jobId } = conversation();
  // The owner dictated over the second turn (seconds 5 to 9).
  addQuietRange(env.db, {
    endedAt: new Date(start + 10_000).toISOString(),
    id: randomUUID(),
    source: "com.apple.dictation",
    startedAt: new Date(start + 4500).toISOString(),
  });
  assign(env.db, {
    jobId,
    speakerLabel: "speaker_0",
    target: { kind: "media" },
    turnIndex: null,
  });
  const page = feed(env.db, 0);
  expect(page.turns.map((t) => t.text)).toEqual(["", ""]);
  expect(page.quietRanges).toHaveLength(1);
});

test("each turn's words come timed, as its text shows them", () => {
  const word = (text: string, from: number, to: number, spacing = " ") => ({
    end: to,
    logprob: null,
    spacing,
    speakerId: "speaker_0",
    start: from,
    text,
  });
  seedConversation(env.db, said.slice(0, 1), {
    at: start,
    words: [
      word("Remember", 0, 0.8, ""),
      word("the", 0.9, 1.1),
      word("plumber.", 1.2, 2),
    ],
  });
  // The owner dictated over "the".
  addQuietRange(env.db, {
    endedAt: new Date(start + 1150).toISOString(),
    id: randomUUID(),
    source: "com.apple.dictation",
    startedAt: new Date(start + 850).toISOString(),
  });
  const [turn] = feed(env.db, 0).turns;
  expect(turn?.text).toBe("Remember plumber.");
  expect(turn?.words).toEqual([
    [0, 800, 8],
    [1200, 2000, 9],
  ]);
});

test("a retired conversation comes with its successor", () => {
  const kept = conversation();
  const gone = randomUUID();
  const before = latestSeq(env.db);
  env.db.transaction((tx) => {
    tx.insert(conversations)
      .values({
        captureEndedAt: new Date(start - 60_000),
        captureStartedAt: new Date(start - 120_000),
        id: gone,
        retiredAt: new Date(),
        successorId: kept.id,
      })
      .run();
    logChange(tx, "conversation", gone);
  });
  const page = feed(env.db, before);
  expect(page.conversations).toHaveLength(1);
  expect(page.conversations[0]).toMatchObject({
    id: gone,
    retired: { successorId: kept.id },
  });
});

test("a conversation says when grouping is done with it, and a job whether it closed on silence", () => {
  // One no source groups (from before sources) is settled from the start.
  const legacy = conversation();
  const legacyConversations = feed(env.db, 0).conversations;
  expect(legacyConversations).toHaveLength(1);
  expect(legacyConversations[0]).toMatchObject({ closed: true, id: legacy.id });
  env.reset();
  // Grouped from a source: open until grouping closes it (one without a source is settled).
  const seeded = conversation();
  env.db
    .update(conversations)
    .set({ sourceId: "dev1" })
    .where(sql`${conversations.id} = ${seeded.id}`)
    .run();
  env.db.transaction((tx) => logChange(tx, "job", seeded.jobId));
  const open = feed(env.db, 0);
  expect(open.conversations).toHaveLength(1);
  expect(open.conversations[0]).toMatchObject({ closed: false, id: seeded.id });
  expect(open.jobs.map((j) => j.endedOnSilence)).toEqual([null]);
  const before = latestSeq(env.db);
  env.db.transaction((tx) => {
    tx.update(conversations)
      .set({ closedAt: new Date() })
      .where(sql`${conversations.id} = ${seeded.id}`)
      .run();
    logChange(tx, "conversation", seeded.id);
  });
  const closedConversations = feed(env.db, before).conversations;
  expect(closedConversations).toHaveLength(1);
  expect(closedConversations[0]).toMatchObject({ closed: true, id: seeded.id });
});

test("a reader's token opens the contract's reads, and corrections only with that scope", async () => {
  const [read, correct] = ["read-test-token", "corrections-test-token"];
  const scoped = createApp(
    services(
      testConfig("http://localhost:1", {
        CORRECTIONS_TOKEN_HASH: sha256Hex(correct),
        READ_TOKEN_HASH: sha256Hex(read),
      }),
      env.db,
      { intelligence: null, search: null }
    )
  );
  const status = async (token: string, path: string, method = "GET") =>
    (
      await scoped.request(path, {
        body: method === "GET" ? null : "{}",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        method,
      })
    ).status;
  const person = `/people/${randomUUID()}`;
  for (const token of [read, correct, OWNER_TOKEN]) {
    expect(await status(token, "/changes")).toBe(200);
  }
  // A read token neither corrects nor reaches the phone's routes; corrections reach only theirs.
  expect(await status(read, person, "PATCH")).toBe(403);
  expect(await status(correct, person, "PATCH")).not.toBe(403);
  expect(await status(correct, "/switches")).toBe(403);
  expect(await status(OWNER_TOKEN, "/switches")).toBe(200);
  expect(await status("nobody", "/changes")).toBe(401);
});

// Regression case: voice-life-token-scope (Life used the phone's all-powerful device token instead of a scoped Life capability).
test("voice-life-token-scope: Life's token opens only Life's reads and explicit writes, never the phone's routes", async () => {
  const life = "life-test-token";
  const scoped = createApp(
    services(
      testConfig("http://localhost:1", {
        LIFE_TOKEN_HASH: sha256Hex(life),
      }),
      env.db,
      { intelligence: null, search: null }
    )
  );
  const status = async (path: string, method = "GET") =>
    (
      await scoped.request(path, {
        body: method === "GET" ? null : "{}",
        headers: {
          Authorization: `Bearer ${life}`,
          "Content-Type": "application/json",
        },
        method,
      })
    ).status;
  for (const [method, path] of [
    ["GET", "/changes"],
    ["GET", "/apple-health"],
    ["GET", "/naming-queue"],
    ["GET", "/owner-voice"],
    ["GET", "/owner-voice/clip"],
    ["GET", "/switches"],
    ["GET", "/turns/clip"],
    ["GET", "/vocabulary"],
    ["POST", "/notifications"],
    ["POST", "/owner-voice/candidates"],
    ["POST", "/owner-voice/confirm"],
    ["POST", "/naming-queue/answer"],
    ["PUT", "/switches"],
    ["PUT", "/vocabulary"],
    ["PATCH", `/people/${randomUUID()}`],
  ] as const) {
    expect(await status(path, method), `${method} ${path}`).not.toBe(403);
  }
  for (const [method, path] of [
    ["POST", "/apple-health"],
    ["POST", "/events"],
    ["POST", "/health/heartbeat"],
    ["POST", "/dictation/composer"],
    ["POST", "/transcription-jobs"],
    // Teaching a voice from the computer never opens a recorded sample or a whole block, which may hold other people.
    ["GET", `/transcripts/${randomUUID()}/audio`],
    ["POST", "/owner-voice"],
    ["GET", "/owner-voice/wake-seeds"],
    ["POST", "/owner-voice/wake-seeds"],
  ] as const) {
    expect(await status(path, method), `${method} ${path}`).toBe(403);
  }
});

test("a cursor past the archive starts over instead of skipping", async () => {
  addQuietRange(env.db, {
    endedAt: new Date(start + 1000).toISOString(),
    id: randomUUID(),
    source: "com.apple.dictation",
    startedAt: new Date(start).toISOString(),
  });
  const ahead = await get(`since=${latestSeq(env.db) + 100}`);
  expect(ahead.quietRanges.length).toBeGreaterThan(0);
  expect(parseCursor(ahead.cursor).seq).toBeLessThanOrEqual(latestSeq(env.db));
});

test("a conversation carries its place, and no run suggests a split any more", () => {
  const { id } = conversation();
  // Named fixes around it: the most accurate names it, and the feed hears of it.
  const before = latestSeq(env.db);
  storeHistory(env.db, {
    fixes: [
      {
        accuracyM: 40,
        latitude: 21,
        longitude: 105.8,
        observedAt: new Date(start - 60_000).toISOString(),
        placeName: "Oakridge 31",
      },
      {
        accuracyM: 8,
        latitude: 21,
        longitude: 105.8,
        observedAt: new Date(start + 30_000).toISOString(),
        placeName: "Bakery, Oakridge 31",
      },
    ],
    visits: [],
  });
  const page = feed(env.db, before);
  expect(page.conversations).toHaveLength(1);
  expect(page.conversations[0]).toMatchObject({
    id,
    place: "Bakery, Oakridge 31",
  });
});

// The run a conversation had until prompt version 11, with its chapter row as it was written.
function summarized(id: string, jobId: string) {
  const turns = [0, 1].map((turnIndex) => ({
    capturedAt: new Date(start + turnIndex * 5000).toISOString(),
    jobId,
    turnIndex,
  }));
  const [run] = env.db
    .insert(intelligenceRuns)
    .values({
      conversationId: id,
      model: "claude-sonnet-5-5",
      promptVersion: LAST_SUMMARY_VERSION,
      provider: "claude-code",
      result: storedResult(0, 1),
      state: "valid",
      turns,
    })
    .returning()
    .all();
  const chapterId = randomUUID();
  env.db
    .insert(chapters)
    .values({
      conversationId: id,
      endAt: new Date(start + 60_000),
      id: chapterId,
      runId: run?.id ?? "",
      startAt: new Date(start),
      summary: "Everything.",
      title: "All of it",
    })
    .run();
  logChange(env.db, "chapter", chapterId);
  logChange(env.db, "conversation", id);
  return turns;
}

test("a conversation with a version-11 summary keeps its title, TLDR and chapters when a voices run follows", () => {
  const { id, jobId } = conversation();
  const turns = summarized(id, jobId);
  const shown = () => {
    const page = feed(env.db, 0);
    const [c] = page.conversations;
    return {
      chapters: page.chapters.map((x) => x.title),
      runId: c?.runId,
      title: c?.title,
      tldr: c?.tldr,
    };
  };
  const old = shown();
  expect(old).toMatchObject({
    chapters: ["All of it"],
    title: "Turns 0-1",
    tldr: "They talked.",
  });
  const [voices] = env.db
    .insert(intelligenceRuns)
    .values({
      conversationId: id,
      createdAt: new Date(Date.now() + 1000),
      model: "claude-sonnet-5-5",
      promptVersion: PROMPT_VERSION,
      provider: "claude-code",
      result: { speakerIdentities: [] },
      state: "valid",
      turns,
    })
    .returning()
    .all();
  // The summary stays; the run the phone sends as `after` is the newest one.
  expect(shown()).toEqual({ ...old, runId: voices?.id });
});

test("a new conversation has no title, no TLDR and no chapter", () => {
  const { id } = conversation();
  const page = feed(env.db, 0);
  expect(page.conversations.find((c) => c.id === id)).toMatchObject({
    runId: null,
    title: null,
    tldr: null,
  });
  expect(page.chapters).toEqual([]);
});

test("a person in more conversations than SQLite's expression depth still pulls their turns", () => {
  // One person's change names every conversation they speak in: one OR per conversation broke at 1,000.
  const personId = randomUUID();
  env.db.transaction(() => {
    env.db.insert(people).values({ id: personId, name: "Ada" }).run();
    const seeded = Array.from({ length: 1100 }, (_, i) =>
      conversation(start + i * 120_000)
    );
    env.db
      .insert(speakerAssignments)
      .values(
        seeded.map(({ jobId }) => ({
          jobId,
          personId,
          source: "owner" as const,
          speakerLabel: "speaker_0",
          status: "person" as const,
        }))
      )
      .run();
  });
  const before = latestSeq(env.db);
  env.db.transaction((tx) => logChange(tx, "person", personId));
  const pulled = feed(env.db, before);
  expect(new Set(pulled.turns.map((t) => t.conversationId)).size).toBe(1100);
});

test("a pull from nothing gets no re-sends for renames made before it began; an older reader still does", async () => {
  const { jobId } = conversation();
  const personId = randomUUID();
  assign(env.db, {
    jobId,
    speakerLabel: "speaker_1",
    target: { id: personId, kind: "new", name: "Marie-Jo" },
    turnIndex: null,
  });
  env.db.transaction((tx) => logChange(tx, "person", personId));
  const renamedAt = latestSeq(env.db);
  const fresh = await get("since=0");
  expect(fresh.cursor).toBe(`${renamedAt}.${renamedAt}`);
  expect(fresh.turns[1]?.speaker.personName).toBe("Marie-Jo");
  // Just before the rename: a pull that began after it holds the turns with this name already.
  const before = renamedAt - 1;
  expect((await get(`since=${before}.${renamedAt}`)).turns).toEqual([]);
  // A reader with no mark (or one that began earlier) may hold the old name: its turns come again.
  expect((await get(`since=${before}`)).turns.map((t) => t.turnIndex)).toEqual([
    0, 1,
  ]);
  expect(
    (await get(`since=${before}.${before}`)).turns.map((t) => t.turnIndex)
  ).toEqual([0, 1]);
});

test("feed carries per-turn speaker.basis: recognized vs owner vs null, scoped to accepted rows only", async () => {
  const { jobId } = conversation();
  const ownerId = randomUUID();
  const guestId = randomUUID();
  env.db.transaction(() => {
    env.db
      .insert(people)
      .values([
        { id: ownerId, isOwner: true, name: "Me" },
        { id: guestId, name: "Ana" },
      ])
      .run();
    // Automatic recognition names speaker_0 as owner; speaker_1 starts unnamed.
    env.db
      .insert(speakerAssignments)
      .values({
        jobId,
        personId: ownerId,
        source: "recognized",
        speakerLabel: "speaker_0",
        status: "person",
      })
      .run();
  });

  const initial = await get("since=0");
  expect(
    initial.turns.map((t) => [t.turnIndex, t.speaker.isOwner, t.speaker.basis])
  ).toEqual([
    [0, true, "recognized"],
    [1, false, null],
  ]);

  // Rejected (unauthenticated) speaker assignment changes nothing.
  const rejected = await app.request(
    `/transcripts/${jobId}/speakers/speaker_1`,
    {
      body: JSON.stringify({
        target: { kind: "person", personId: ownerId },
        turnIndex: 1,
      }),
      headers: { "content-type": "application/json" },
      method: "PUT",
    }
  );
  expect(rejected.status).toBe(401);
  expect(
    (await get("since=0")).turns.map((t) => [
      t.turnIndex,
      t.speaker.isOwner,
      t.speaker.basis,
    ])
  ).toEqual([
    [0, true, "recognized"],
    [1, false, null],
  ]);

  // Accepted owner per-turn assignment on turn 1 sets basis="owner" on turn 1 only; turn 0 stays "recognized".
  const accepted = await app.request(
    `/transcripts/${jobId}/speakers/speaker_1`,
    {
      body: JSON.stringify({
        target: { kind: "person", personId: ownerId },
        turnIndex: 1,
      }),
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "content-type": "application/json",
      },
      method: "PUT",
    }
  );
  expect(accepted.status).toBe(200);
  expect(
    (await get("since=0")).turns.map((t) => [
      t.turnIndex,
      t.speaker.isOwner,
      t.speaker.basis,
    ])
  ).toEqual([
    [0, true, "recognized"],
    [1, true, "owner"],
  ]);

  // Assigning speaker_1 (whole label) to a guest still leaves turn 0 recognized as owner.
  assign(env.db, {
    jobId,
    speakerLabel: "speaker_1",
    target: { kind: "person", personId: guestId },
    turnIndex: null,
  });
  const afterGuest = await get("since=0");
  expect(
    afterGuest.turns.find((t) => t.turnIndex === 0)?.speaker
  ).toMatchObject({ basis: "recognized", isOwner: true });
});

test("feed says when the answer names no one, a split voice included; a named or unanswered voice does not", async () => {
  const { jobId } = conversation();
  const ana = randomUUID();
  env.db.insert(people).values({ id: ana, name: "Ana" }).run();
  // The recogniser split speaker_1: its turn has its own unnamed row, and the label sounds like a stranger.
  env.db
    .insert(speakerAssignments)
    .values([
      {
        jobId,
        source: "recognized",
        speakerLabel: "speaker_1",
        status: "unknown",
        turnIndex: 1,
      },
      {
        jobId,
        source: "recognized",
        speakerLabel: "speaker_1",
        status: "stranger",
      },
    ])
    .run();
  const noOne = async () =>
    (await get("since=0")).turns.map((t) => t.speaker.isNoOne);
  const answer = (target: Parameters<typeof assign>[1]["target"]) =>
    assign(env.db, {
      jobId,
      speakerLabel: "speaker_1",
      target,
      turnIndex: null,
    });
  // A label that only sounds like a stranger says nothing of the turn split from it.
  expect(await noOne()).toEqual([false, false]);
  // "A stranger" is `unknown` here.
  const noOneAnswers: Parameters<typeof assign>[1]["target"][] = [
    { kind: "unknown" },
    { kind: "media" },
    { kind: "not_relevant" },
    {
      candidates: { people: [ana], unknown: true },
      kind: "several",
      personId: null,
    },
  ];
  for (const target of noOneAnswers) {
    answer(target);
    expect(await noOne()).toEqual([false, true]);
  }
  answer({ kind: "person", personId: ana });
  expect(await noOne()).toEqual([false, false]);
});

test("a turn that itself sounds like a stranger names no one", async () => {
  const { jobId } = conversation();
  env.db
    .insert(speakerAssignments)
    .values({
      jobId,
      source: "recognized",
      speakerLabel: "speaker_0",
      status: "stranger",
    })
    .run();
  expect((await get("since=0")).turns.map((t) => t.speaker.isNoOne)).toEqual([
    true,
    false,
  ]);
});
