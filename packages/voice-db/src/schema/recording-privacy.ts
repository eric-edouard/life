// What the owner chose to keep of what the Pendant hears (docs/plans/2026-12-28-recording-privacy.md). All of it stays
// empty while he keeps everyone's voice, audio and words, which is also what an empty table means.
import { clock } from "@life/server/src/core/clock";
import { sql } from "drizzle-orm";
import {
  blob,
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { createdAt, instant, json, newId, uuid } from "./columns";
import { people } from "./speakers-and-people";
import {
  pageBounds,
  pageRanges,
  transcriptionJobs,
} from "./transcription-jobs";

// Whose voices are kept, and what of them.
export const keptVoicesChoices = ["everyone", "my_conversations"] as const;
export const keptAudioChoices = ["audio_and_words", "words"] as const;

// Each choice he made, never edited: a recording follows the ones in force while it was captured.
export const recordingChoices = sqliteTable("recording_choices", {
  at: instant("at").notNull(),
  audio: text("audio", { enum: keptAudioChoices }).notNull(),
  // Life's own number for the choice, newer than every one before.
  revision: integer("revision").primaryKey(),
  voices: text("voices", { enum: keptVoicesChoices }).notNull(),
});

// How a voice sounds, kept where its recordings aren't: in "Words only", the one clip of a named person or the
// owner. A new recognition model reads it again.
export const voiceClips = sqliteTable(
  "voice_clips",
  {
    // Ogg Opus, up to 10 seconds.
    audio: blob("audio").$type<Uint8Array>().notNull(),
    createdAt,
    durationSeconds: real("duration_seconds").notNull(),
    embeddings: json("embeddings").$type<number[][]>().notNull(),
    id: uuid("id").primaryKey().$defaultFn(newId),
    // The job it was cut from, and it goes with it.
    jobId: uuid("job_id")
      .notNull()
      .references(() => transcriptionJobs.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
    modelRevision: text("model_revision").notNull(),
    personId: uuid("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
  },
  (t) => [
    uniqueIndex("voice_clips_person").on(t.personId),
    index("voice_clips_job").on(t.jobId),
  ]
);

// The pages that went to the holding store instead of the archive, for good and without content: a page sent again is
// answered from here even once its audio is deleted. Settled before any audio is.
export const heldPages = sqliteTable(
  "held_pages",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    // `lost`: the holding store went without deciding, so a phone that still has the pages sends them again.
    outcome: text("outcome", { enum: ["released", "deleted", "lost"] }),
    pages: pageRanges("pages").notNull(),
    ...pageBounds(),
    receivedAt: instant("received_at").notNull().$defaultFn(clock),
    settledAt: instant("settled_at"),
    sourceId: text("source_id").notNull(),
  },
  (t) => [
    index("held_pages_source_last").on(t.sourceId, t.lastPage),
    index("held_pages_waiting")
      .on(t.sourceId, t.receivedAt)
      .where(sql`${t.settledAt} is null`),
    check(
      "held_pages_settled",
      sql`(${t.settledAt} is null) = (${t.outcome} is null)`
    ),
  ]
);
