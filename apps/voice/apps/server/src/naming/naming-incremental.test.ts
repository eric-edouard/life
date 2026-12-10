import { expect, spyOn, test } from "bun:test";
import { people, speakerAssignments } from "@voice/db/schema";
import { logChange } from "../store/change-log";
import { seedConversation, testDb } from "../test-support/testing";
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
  const profiles = await import("../store/profiles");
  const read = profiles.readSpeakerProfiles;
  let sampled = 0;
  const spy = spyOn(profiles, "readSpeakerProfiles").mockImplementation(
    (db) => {
      const reader = read(db);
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
  } finally {
    spy.mockRestore();
    fixture.drop();
  }
});
