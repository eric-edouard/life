import { describe, expect, it, spyOn } from "bun:test";

import { connect } from "@voice/db";
import {
  events,
  ownerVoice,
  people,
  speakerAssignments,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { eq } from "drizzle-orm";

import {
  seedConversation,
  seedTranscript,
  testDb,
} from "../../test-support/testing";
import { logChange } from "../store/housekeeping/change-log";
import { inTransaction } from "../store/index";
import * as profileStore from "../store/people/profiles";
import { readProfiles, speakerVoice, weighProfiles } from "./profiles";

const vec = (axis: number) =>
  Array.from({ length: 192 }, (_, i) => (i === axis ? 1 : 0));

describe("readProfiles cache invalidation", () => {
  it("reuses cached profiles across reads and non-profile writes", () => {
    const env = testDb();
    try {
      const spy = spyOn(profileStore, "evidenceRows");
      try {
        const first = readProfiles(env.db);
        const second = readProfiles(env.db);
        expect(second).toBe(first);
        expect(spy).toHaveBeenCalledTimes(1);

        // Non-profile table writes never invalidate the profile cache.
        env.db
          .insert(events)
          .values({
            at: new Date(1000),
            fields: "{}",
            name: "hey_life.warmed",
            source: "server",
          })
          .run();
        expect(readProfiles(env.db)).toBe(first);
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    } finally {
      env.drop();
    }
  });

  it("invalidates on every profile-input insert, in-place update, and delete outside change_log", () => {
    const env = testDb();
    try {
      const a = env.db
        .insert(people)
        .values({ isOwner: false, name: "Speaker One" })
        .returning()
        .get();
      const b = env.db
        .insert(people)
        .values({ isOwner: false, name: "Speaker Two" })
        .returning()
        .get();
      const turns = [
        { end: 5, speakerId: "speaker_0", start: 0, text: "Hello" },
      ];
      const conv = seedConversation(env.db, turns);
      const jobId = seedTranscript(env.db, turns);
      const sample = env.db
        .insert(voiceSamples)
        .values({
          conversationId: conv.id,
          createdAt: new Date(1000),
          durationSeconds: 5,
          embedding: vec(1),
          jobId,
          modelId: "m",
          modelRevision: "r",
          speakerLabel: "speaker_0",
          turnIndex: 0,
        })
        .returning()
        .get();

      // Initial empty profiles cached.
      expect(readProfiles(env.db).size).toBe(0);

      // 1. voice_profiles INSERT (no logChange)
      const vp = env.db
        .insert(voiceProfiles)
        .values({ personId: a.id, sampleId: sample.id })
        .returning()
        .get();
      expect(
        readProfiles(env.db)
          .get("m@r")
          ?.people.map((p) => p.personId)
      ).toEqual([a.id]);

      // 2. voice_profiles in-place UPDATE person_id (row count & max id unchanged)
      env.db
        .update(voiceProfiles)
        .set({ personId: b.id })
        .where(eq(voiceProfiles.id, vp.id))
        .run();
      expect(
        readProfiles(env.db)
          .get("m@r")
          ?.people.map((p) => p.personId)
      ).toEqual([b.id]);

      // 3. people in-place UPDATE is_owner (row count & max id unchanged)
      env.db
        .update(people)
        .set({ isOwner: true })
        .where(eq(people.id, b.id))
        .run();
      expect(readProfiles(env.db).get("m@r")?.people[0]?.isOwner).toBe(true);

      // 4. voice_samples in-place UPDATE duration_seconds below threshold
      env.db
        .update(voiceSamples)
        .set({ durationSeconds: 0.5 })
        .where(eq(voiceSamples.id, sample.id))
        .run();
      expect(readProfiles(env.db).size).toBe(0);
      env.db
        .update(voiceSamples)
        .set({ durationSeconds: 5 })
        .where(eq(voiceSamples.id, sample.id))
        .run();
      expect(readProfiles(env.db).get("m@r")?.people).toHaveLength(1);

      // 5. owner_voice INSERT + DELETE (no logChange)
      const ov = env.db
        .insert(ownerVoice)
        .values({
          durationSeconds: 6,
          embedding: vec(2),
          modelId: "m2",
          modelRevision: "r2",
          personId: b.id,
        })
        .returning()
        .get();
      expect(readProfiles(env.db).get("m2@r2")?.people[0]?.isOwner).toBe(true);
      env.db.delete(ownerVoice).where(eq(ownerVoice.id, ov.id)).run();
      expect(readProfiles(env.db).has("m2@r2")).toBe(false);

      // 6. speaker_assignments stranger INSERT -> UPDATE -> DELETE + voice_samples stranger INSERT
      const strangerJob = seedTranscript(env.db, turns);
      const strangerConv = seedConversation(env.db, turns);
      env.db
        .insert(speakerAssignments)
        .values({
          candidates: null,
          jobId: strangerJob,
          personId: null,
          source: "owner",
          speakerLabel: "speaker_0",
          status: "unknown",
        })
        .run();
      expect(readProfiles(env.db).get("m@r")?.strangers).toHaveLength(0);
      // Inserting a voice_sample for an existing owner-unknown stranger invalidates cache.
      env.db
        .insert(voiceSamples)
        .values({
          conversationId: strangerConv.id,
          createdAt: new Date(2000),
          durationSeconds: 5,
          embedding: vec(3),
          jobId: strangerJob,
          modelId: "m",
          modelRevision: "r",
          speakerLabel: "speaker_0",
          turnIndex: 0,
        })
        .run();
      expect(readProfiles(env.db).get("m@r")?.strangers).toHaveLength(1);
      // In-place UPDATE on speaker_assignments removes stranger status.
      env.db
        .update(speakerAssignments)
        .set({ status: "person" })
        .where(eq(speakerAssignments.jobId, strangerJob))
        .run();
      expect(readProfiles(env.db).get("m@r")?.strangers).toHaveLength(0);

      // 7. voice_profiles DELETE
      env.db.delete(voiceProfiles).where(eq(voiceProfiles.id, vp.id)).run();
      expect(readProfiles(env.db).size).toBe(0);

      // 8. change_log kind='person' invalidates even without a table write
      const spy = spyOn(profileStore, "evidenceRows");
      try {
        readProfiles(env.db);
        expect(spy).toHaveBeenCalledTimes(0);
        logChange(env.db, "person", b.id);
        readProfiles(env.db);
        expect(spy).toHaveBeenCalledTimes(1);
      } finally {
        spy.mockRestore();
      }
    } finally {
      env.drop();
    }
  });

  it("sees uncommitted writes inside a transaction and never poisons the cache on rollback", () => {
    const env = testDb();
    try {
      const owner = env.db
        .insert(people)
        .values({ isOwner: true, name: "Owner" })
        .returning()
        .get();
      expect(readProfiles(env.db).size).toBe(0);

      expect(() =>
        inTransaction(env.db, (tx) => {
          tx.insert(ownerVoice)
            .values({
              durationSeconds: 6,
              embedding: vec(4),
              modelId: "m",
              modelRevision: "r",
              personId: owner.id,
            })
            .run();
          expect(readProfiles(tx).get("m@r")?.people).toHaveLength(1);
          throw new Error("rollback");
        })
      ).toThrow("rollback");

      expect(readProfiles(env.db).size).toBe(0);
    } finally {
      env.drop();
    }
  });

  it("invalidates across separate connections and skips caching on read-only connections", () => {
    const env = testDb();
    const dbFile = env.db.$client.filename;
    const writer = connect(dbFile);
    const reader = connect(dbFile, { readonly: true });
    try {
      const owner = env.db
        .insert(people)
        .values({ isOwner: true, name: "Owner" })
        .returning()
        .get();
      expect(readProfiles(env.db).size).toBe(0);

      // Separate connection writes owner_voice: PRAGMA data_version bumps on env.db.
      writer
        .insert(ownerVoice)
        .values({
          durationSeconds: 6,
          embedding: vec(7),
          modelId: "m",
          modelRevision: "r",
          personId: owner.id,
        })
        .run();
      expect(readProfiles(env.db).get("m@r")?.people).toHaveLength(1);

      // Read-only connection works cleanly without failing temp-table setup.
      expect(readProfiles(reader).get("m@r")?.people).toHaveLength(1);
    } finally {
      reader.$client.close(true);
      writer.$client.close(true);
      env.drop();
    }
  });
});

describe("speakerVoice model selection", () => {
  it("picks the model with the most clean speech even when a minority/old-model sample appears first", () => {
    const voice = speakerVoice([
      {
        durationSeconds: 3,
        embedding: vec(0),
        modelId: "old",
        modelRevision: "1",
        turnIndex: 0,
      },
      {
        durationSeconds: 5,
        embedding: vec(1),
        modelId: "new",
        modelRevision: "2",
        turnIndex: 1,
      },
      {
        durationSeconds: 6,
        embedding: vec(1),
        modelId: "new",
        modelRevision: "2",
        turnIndex: 2,
      },
    ]);
    expect(voice.model).toBe("new@2");
    expect(voice.samples).toHaveLength(2);
    expect(voice.vector).not.toBeNull();
  });

  it("weighProfiles counts >=1.5 s owner clips only once the owner has a >=3 s sample, never for others or strangers", () => {
    const row = (
      personId: string,
      isOwner: boolean,
      conversationId: string,
      durationSeconds: number,
      slot: number
    ) => ({
      conversationId,
      durationSeconds,
      embedding: vec(slot),
      isOwner,
      modelId: "m",
      modelRevision: "r",
      personId,
      sampleId: `s-${conversationId}`,
    });

    // Without a >=3 s owner sample, 2.4 s owner clip does not build a profile.
    const unestablished = weighProfiles(
      [row("owner", true, "c1", 2.4, 0)],
      [
        {
          conversationId: "s1",
          durationSeconds: 2.4,
          embedding: vec(1),
          modelId: "m",
          modelRevision: "r",
        },
      ]
    );
    expect(unestablished.size).toBe(0);

    // With a >=3 s owner sample, owner's 2.4 s clip counts, while 1.4 s, non-owner 2.4 s, and stranger 2.4 s stay out.
    const established = weighProfiles(
      [
        row("owner", true, "c0", 4, 0),
        row("owner", true, "c1", 2.4, 1),
        row("owner", true, "c2", 1.4, 2),
        row("friend", false, "c3", 2.4, 3),
      ],
      [
        {
          conversationId: "s1",
          durationSeconds: 2.4,
          embedding: vec(4),
          modelId: "m",
          modelRevision: "r",
        },
      ]
    );
    const model = established.get("m@r");
    expect(model?.people).toHaveLength(1);
    expect(model?.people[0]?.personId).toBe("owner");
    expect(model?.people[0]?.conversations).toEqual(["c0", "c1"]);
    expect(model?.strangers).toHaveLength(0);
  });
});
