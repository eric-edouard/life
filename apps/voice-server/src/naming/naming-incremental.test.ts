import { describe, expect, it, spyOn, test } from "bun:test";

import {
  conversations,
  people,
  speakerAssignments,
  voiceSamples,
} from "@voice/db/schema";

import {
  seedConversation,
  seedTranscript,
  testDb,
} from "../../test-support/testing";
import { latestSeq, logChange } from "../store/housekeeping/change-log";
import { expireVoiceSamples } from "../store/people/assignments";
import { cardsForJobs } from "./naming-cache";
import { namingQueue } from "./naming-queue";

test("voice-claim-unattempted-first: one changed conversation rebuilds only its naming group", async () => {
  const fixture = testDb();
  const env = fixture;
  const [me] = env.db
    .insert(people)
    .values({ isOwner: true, name: "Owner" })
    .returning()
    .all();
  const turns = Array.from({ length: 16 }, (_, i) => ({
    end: i * 10 + 9,
    speakerId: `speaker_${i % 2}`,
    start: i * 10,
    text: `turn ${i}`,
  }));
  const held = Array.from({ length: 20 }, (_, i) => {
    const conversation = seedConversation(env.db, turns, {
      at: Date.parse("2026-10-10T05:00:00Z") + i * 3_600_000,
      words: turns.map((t) => ({ ...t, logprob: null, spacing: " " })),
    });
    env.db
      .insert(speakerAssignments)
      .values({
        jobId: conversation.jobId,
        personId: me?.id ?? "",
        source: "owner",
        speakerLabel: "speaker_0",
        status: "person",
      })
      .run();
    return conversation;
  });
  const profiles = await import("../speakers/profiles");
  const read = profiles.readSpeakerProfiles;
  let sampled = 0;
  const spy = spyOn(profiles, "readSpeakerProfiles").mockImplementation(
    (db, existing) => {
      const reader = read(db, existing);
      return {
        ...reader,
        samples: (voices) => {
          sampled += 1;
          return reader.samples(voices);
        },
      };
    }
  );
  try {
    const queue = namingQueue(env.db);
    const before = queue.items();
    expect(before).toHaveLength(20);
    sampled = 0;
    expect(queue.items()).toBe(before);
    expect(sampled).toBe(0);
    logChange(env.db, "conversation", held[0]?.id ?? "");
    const readsBefore = spyOn(env.db.$client, "prepare");
    const after = queue.items();
    const sql = readsBefore.mock.calls.map(([query]) => query);
    readsBefore.mockRestore();
    expect(
      sql.some(
        (query) =>
          query.includes('from "conversations"') && query.includes("order by")
      )
    ).toBe(false);
    expect(sampled).toBe(1);
    expect(after).toEqual(namingQueue(env.db).items());
    const normal = seedConversation(env.db, turns, {
      at: Date.parse("2026-11-10T05:00:00Z"),
      words: turns.map((t) => ({ ...t, logprob: null, spacing: " " })),
    });
    queue.items();
    sampled = 0;
    const evidence = await import("../store/people/profiles");
    const reads = spyOn(evidence, "evidenceRows");
    try {
      logChange(env.db, "job", normal.jobId);
      logChange(env.db, "turn", `${normal.jobId}:0`);
      queue.items();
      expect(sampled).toBeLessThanOrEqual(1);
      expect(reads).not.toHaveBeenCalled();
      sampled = 0;
      logChange(env.db, "person", me?.id ?? "");
      queue.items();
      expect(sampled).toBeGreaterThan(1);
      expect(reads).toHaveBeenCalledTimes(1);
    } finally {
      reads.mockRestore();
    }
  } finally {
    spy.mockRestore();
    fixture.drop();
  }
});

test("voice-naming-evidence-expiry: orphan sample expiry refreshes cached naming evidence", async () => {
  const fixture = testDb();
  const { db } = fixture;
  db.insert(people).values({ isOwner: true, name: "Owner" }).run();
  const turns = [
    { end: 5, speakerId: "speaker_0", start: 0, text: "Synthetic words" },
  ];
  const held = seedConversation(db, turns);
  const jobId = seedTranscript(db, turns);
  db.insert(voiceSamples)
    .values({
      conversationId: held.id,
      createdAt: new Date(0),
      durationSeconds: 5,
      embedding: [1, 0],
      jobId,
      modelId: "test",
      modelRevision: "r1",
      speakerLabel: "speaker_0",
      turnIndex: 0,
    })
    .run();
  const profiles = await import("../speakers/profiles");
  const read = spyOn(profiles, "readSpeakerProfiles");
  try {
    const queue = namingQueue(db);
    const before = queue.items();
    expect(queue.items()).toBe(before);
    expect(read).toHaveBeenCalledTimes(1);
    const seq = latestSeq(db);
    expect(expireVoiceSamples(db)).toBe(1);
    expect(db.select().from(voiceSamples).all()).toEqual([]);
    expect(latestSeq(db)).toBeGreaterThan(seq);
    const after = queue.items();
    expect(after).not.toBe(before);
    expect(read).toHaveBeenCalledTimes(2);
    expect(after).toEqual(namingQueue(db).items());
    const afterSeq = latestSeq(db);
    expect(expireVoiceSamples(db)).toBe(0);
    expect(latestSeq(db)).toBe(afterSeq);
    expect(queue.items()).toBe(after);
  } finally {
    read.mockRestore();
    fixture.drop();
  }
});

const sample = {
  words: 350,
  duration: 12,
  hour: 3_600_000,
  rate: 100,
  groups: 3,
};
const groupedJobs = (db: ReturnType<typeof testDb>["db"]): string[] => {
  db.insert(people).values({ isOwner: true, name: "Owner" }).run();
  const turns = [
    {
      end: sample.duration,
      start: 0,
      speakerId: "guest",
      text: "word ".repeat(sample.words),
    },
  ];
  const jobs = Array.from({ length: 4 }, (_, i) =>
    seedConversation(db, turns, {
      at: Date.parse("2026-10-01T02:00:00Z") + i * sample.hour,
      words: Array.from({ length: sample.words }, (_word, n) => ({
        end: (n + 1) / sample.rate,
        start: n / sample.rate,
        spacing: " ",
        logprob: 0,
        speakerId: "guest",
        text: "word",
      })),
    })
  );
  for (const job of jobs.slice(0, 2)) {
    db.insert(speakerAssignments)
      .values({
        jobId: job.jobId,
        speakerLabel: "guest",
        candidateId: "common",
        source: "recognized",
        status: "candidate",
      })
      .run();
  }
  return jobs.map((j) => j.jobId);
};
describe("voice-queue-progress", () => {
  it("scoped groups keep all members and original order across job and query ties", () => {
    const env = testDb();
    try {
      const ids = groupedJobs(env.db);
      const cards = cardsForJobs(namingQueue(env.db).items());

      const selected = cardsForJobs(cards, [
        ids[3] ?? "",
        ids[0] ?? "",
        ids[0] ?? "",
      ]);
      expect(selected).toStrictEqual(
        cards.filter((c) =>
          c.voices.some((v) => v.jobId === ids[0] || v.jobId === ids[3])
        )
      );
      expect(
        selected.find((c) => c.id === "common")?.voices.map((v) => v.jobId)
      ).toStrictEqual(ids.slice(0, 2));
      expect({
        total: cards.length,
        one: cardsForJobs(cards, [ids[2] ?? ""]).length,
      }).toStrictEqual({ total: sample.groups, one: 1 });
    } finally {
      env.drop();
    }
  });
});

const growth = { total: 259, changed: 129, start: 1000, end: 2000 };
const warmQueue = (
  db: ReturnType<typeof testDb>["db"]
): { queue: ReturnType<typeof namingQueue>; changed: string[] } => {
  db.insert(people).values({ isOwner: true, name: "Owner" }).run();
  const ids = Array.from({ length: growth.total }, (_, i) => String(i));
  db.transaction((tx) => {
    for (const id of ids) {
      tx.insert(conversations)
        .values({
          id,
          captureStartedAt: new Date(growth.start),
          captureEndedAt: new Date(growth.end),
        })
        .run();
    }
  });
  const queue = namingQueue(db);
  queue.items();
  const changed = ids.slice(0, growth.changed);
  logChange(db, "conversation", changed);
  return { queue, changed };
};
describe("voice-queue-progress: large changes", () => {
  it("reads only the changed conversations past the first page", async () => {
    const env = testDb();
    const turns = await import("../transcribe/transcript");
    const { queue, changed } = warmQueue(env.db);
    const read = spyOn(turns, "loadTurns");
    try {
      queue.items();
      expect(
        read.mock.calls
          .map(([, id]) => id)
          .toSorted((a, b) => a.localeCompare(b))
      ).toStrictEqual(changed.toSorted((a, b) => a.localeCompare(b)));
    } finally {
      read.mockRestore();
      env.drop();
    }
  });
});
