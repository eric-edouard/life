import { expect, spyOn, test } from "bun:test";
import { people, speakerAssignments, voiceSamples } from "@voice/db/schema";
import { expireVoiceSamples } from "../store/assignments";
import { latestSeq, logChange } from "../store/change-log";
import {
  seedConversation,
  seedTranscript,
  testDb,
} from "../test-support/testing";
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
    const after = queue.items();
    expect(sampled).toBe(1);
    expect(after).toEqual(namingQueue(env.db).items());
    const normal = seedConversation(env.db, turns, {
      at: Date.parse("2026-11-10T05:00:00Z"),
      words: turns.map((t) => ({ ...t, logprob: null, spacing: " " })),
    });
    queue.items();
    sampled = 0;
    const evidence = await import("../store/profiles");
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
