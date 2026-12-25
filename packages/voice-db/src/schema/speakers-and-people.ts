import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import { boolean, createdAt, json, newId, updatedAt, uuid } from "./columns";
import { transcripts } from "./transcription-jobs";

// A speaker label ("speaker_0") goes to a person, unknown, a stranger or an unnamed candidate cluster;
// `not_relevant` is his "Not relevant" (maybe someone he knows; never asked again, never a stranger).
// Only owner actions create people or add voice evidence; recognition writes only source "recognized".
export const speakerStatuses = [
  "person",
  "unknown",
  "candidate",
  "media",
  "not_relevant",
  // Recognized only: sounds like the voices he answered "Not anyone I know" for (speakers/decide.ts).
  "stranger",
] as const;
export const assignmentSources = ["recognized", "owner"] as const;

// Named by the owner only.
export const people = sqliteTable("people", {
  // Other names the owner uses for them ("Mamie", "Jojo"): set on their page or by a merge, never
  // learned from what the summaries heard.
  aliases: json<string[]>("aliases")
    .notNull()
    .$defaultFn(() => []),
  createdAt,
  id: uuid("id").primaryKey().$defaultFn(newId),
  // The owner himself: his turns are what "talks with the owner" counts against.
  isOwner: boolean("is_owner").notNull().default(false),
  name: text("name").notNull(),
  // A rename reaches search through this.
  updatedAt,
});

// One embedding per clean transcript turn, cut by the server from the job's bucket audio, or by
// the phone before the rebuild. The audio itself is never stored. Not evidence for anyone
// until an owner action says so.
export const voiceSamples = sqliteTable(
  "voice_samples",
  {
    conversationId: uuid("conversation_id").notNull(),
    createdAt,
    durationSeconds: real("duration_seconds").notNull(),
    embedding: json("embedding").$type<number[]>().notNull(),
    id: uuid("id").primaryKey().$defaultFn(newId),
    jobId: uuid("job_id")
      .notNull()
      .references(() => transcripts.jobId),
    modelId: text("model_id").notNull(),
    modelRevision: text("model_revision").notNull(),
    speakerLabel: text("speaker_label").notNull(),
    turnIndex: integer("turn_index").notNull(),
  },
  (t) => [unique("voice_samples_turn").on(t.jobId, t.turnIndex)]
);

// A person's voice profile: samples the owner attributed to them. A sample is evidence
// for at most one person. Deleting rows here never touches transcripts or samples.
export const voiceProfiles = sqliteTable("voice_profiles", {
  createdAt,
  id: uuid("id").primaryKey().$defaultFn(newId),
  personId: uuid("person_id")
    .notNull()
    .references(() => people.id),
  sampleId: uuid("sample_id")
    .notNull()
    .unique()
    .references(() => voiceSamples.id),
});

// Who a speaker label is, per transcript. turnIndex is null for the whole label, or set
// for an owner correction of a single turn. Recognition never overwrites owner rows.
export const speakerAssignments = sqliteTable(
  "speaker_assignments",
  {
    candidateId: uuid("candidate_id"),
    // The owner's "several people": who, and someone unknown too (speakers/decide.ts `decide`).
    candidates: json("candidates").$type<{
      people: string[];
      unknown: boolean;
    }>(),
    id: uuid("id").primaryKey().$defaultFn(newId),
    jobId: uuid("job_id")
      .notNull()
      .references(() => transcripts.jobId),
    margin: real("margin"),
    // "Several people" before `candidates`: waits in the queue as it is; dropped once none is left.
    mixed: boolean("mixed").notNull().default(false),
    personId: uuid("person_id").references(() => people.id),
    // No longer written or read (rechecks went): kept, as dropping it is a migration of the archive.
    rechecked: boolean("rechecked").notNull().default(false),
    score: real("score"),
    source: text("source", { enum: assignmentSources }).notNull(),
    speakerLabel: text("speaker_label").notNull(),
    status: text("status", { enum: speakerStatuses }).notNull(),
    turnIndex: integer("turn_index"),
    updatedAt,
  },
  (t) => [
    index("speaker_assignments_split_candidates")
      .on(t.jobId, t.turnIndex)
      .where(
        sql`${t.source} = 'recognized' and ${t.turnIndex} is not null and ${t.candidateId} is not null and ${t.personId} is null`
      ),
    // One row per scope, the whole label (no turn) included.
    uniqueIndex("speaker_assignments_scope").on(
      t.jobId,
      t.speakerLabel,
      sql`coalesce(${t.turnIndex}, -1)`
    ),
  ]
);

// A naming card (naming-queue.ts), identified by its voice group or job/label.
export const suggestionKinds = [
  "new_person",
  "known_person",
  "several",
  "same_person",
] as const;
export type Candidates = NonNullable<
  (typeof speakerAssignments.$inferSelect)["candidates"]
>;
export interface Suggestion {
  conversations: number;
  // Turns where its name was said, cut short.
  evidence: { at: string | null; conversationId: string; text: string }[];
  // Turns it traded with the owner (one each way).
  exchanges: number;
  id: string;
  kind: (typeof suggestionKinds)[number];
  name: string | null;
  personId: string | null; // known_person: who the summaries think it is
  seconds: number;
  voices: {
    conversationId: string;
    jobId: string;
    speakerLabel: string;
  }[];
}

// Explicit setup has no transcript. Each saved clip is its own exemplar for that model.
export const ownerVoice = sqliteTable("owner_voice", {
  createdAt,
  durationSeconds: real("duration_seconds").notNull(),
  embedding: json<number[]>("embedding").notNull(),
  id: uuid("id").primaryKey().$defaultFn(newId),
  modelId: text("model_id").notNull(),
  modelRevision: text("model_revision").notNull(),
  personId: uuid("person_id")
    .notNull()
    .references(() => people.id),
});

// Pairs of people the owner already said are different people (`same_person` card dismissed): flagged once (#266).
export const samePersonDismissed = sqliteTable(
  "same_person_dismissed",
  {
    createdAt,
    fromPersonId: uuid("from_person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    intoPersonId: uuid("into_person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.intoPersonId, t.fromPersonId] })]
);
