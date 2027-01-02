// Voice samples: the embeddings of a job's clean turns, and the evidence the owner's answers make of them.
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  conversationJobs,
  conversations,
  transcripts,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { and, eq, gt, inArray, isNull, lte } from "drizzle-orm";

import { logChange } from "../housekeeping/change-log";
import { speakerOf } from "./assignments";

export type Sample = typeof voiceSamples.$inferSelect;

export const modelKey = (s: Pick<Sample, "modelId" | "modelRevision">) =>
  `${s.modelId}@${s.modelRevision}`;

// A job's transcript, null before it has one.
export const loadTranscript = (db: Db, jobId: string) =>
  db
    .select({ parsed: transcripts.parsed })
    .from(transcripts)
    .where(eq(transcripts.jobId, jobId))
    .get() ?? null;

// The live conversations that hold the job (`conversation_jobs`; a job over a boundary is in two),
// none while it waits for grouping. Read by the view's own `where`, so SQLite seeks the job's
// turns; a join on the view builds all of it (70 ms a call on a month's archive).
export const holdingConversations = (db: Db, jobId: string) =>
  db
    .select({ id: conversationJobs.conversationId })
    .from(conversationJobs)
    .where(eq(conversationJobs.jobId, jobId))
    .all()
    .map((c) => c.id);

export function holdingConversationForTurn(
  db: Db,
  jobId: string,
  startAt: Date
) {
  const ids = holdingConversations(db, jobId);
  if (ids.length <= 1) {
    return ids[0] ?? null;
  }
  const match = db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        inArray(conversations.id, ids),
        isNull(conversations.retiredAt),
        lte(conversations.captureStartedAt, startAt),
        gt(conversations.captureEndedAt, startAt)
      )
    )
    .get();
  return match?.id ?? ids[0] ?? null;
}

export const readTurnSample = (db: Db, jobId: string, turnIndex: number) =>
  db
    .select()
    .from(voiceSamples)
    .where(
      and(eq(voiceSamples.jobId, jobId), eq(voiceSamples.turnIndex, turnIndex))
    )
    .get();

export const hasVoiceProfileEvidence = (
  db: Db,
  personId: string,
  sampleId: string
) =>
  db
    .select({ id: voiceProfiles.id })
    .from(voiceProfiles)
    .where(
      and(
        eq(voiceProfiles.personId, personId),
        eq(voiceProfiles.sampleId, sampleId)
      )
    )
    .get() !== undefined;

export function replaceTurnSample(
  tx: Db,
  sample: typeof voiceSamples.$inferInsert
) {
  const existing = readTurnSample(tx, sample.jobId, sample.turnIndex);
  if (existing) {
    tx.delete(voiceProfiles)
      .where(eq(voiceProfiles.sampleId, existing.id))
      .run();
    tx.delete(voiceSamples).where(eq(voiceSamples.id, existing.id)).run();
  }
  const inserted = tx.insert(voiceSamples).values(sample).returning().get();
  logChange(tx, "job", sample.jobId);
  return inserted;
}

// Stores the server's embeddings of a job's clean turns (excerpts.ts) and marks the job cut. A
// turn already sampled, by the phone before the rebuild, keeps its sample.
export const keepServerSamples = (
  db: Db,
  jobId: string,
  samples: (typeof voiceSamples.$inferInsert)[]
) =>
  db.transaction((tx) => {
    const kept =
      samples.length > 0
        ? tx
            .insert(voiceSamples)
            .values(samples)
            .onConflictDoNothing()
            .returning()
            .all()
        : [];
    for (const sample of kept) {
      evidenceFromAnswer(tx, sample);
    }
    tx.update(transcripts)
      .set({ excerptsAt: clock() })
      .where(eq(transcripts.jobId, jobId))
      .run();
    if (kept.length > 0) {
      logChange(tx, "job", jobId);
    }
  });

// A sample is evidence only of the one person the owner's answer for its turn or speaker names.
function evidenceFromAnswer(tx: Db, sample: Sample) {
  const owner = speakerOf(
    tx
      .select()
      .from(assignments)
      .where(
        and(
          eq(assignments.jobId, sample.jobId),
          eq(assignments.source, "owner")
        )
      )
      .all(),
    sample.speakerLabel,
    sample.turnIndex
  );
  const person = owner?.candidates ? null : (owner?.personId ?? null);
  setEvidence(tx, [sample.id], person);
}

export function setEvidence(
  db: Db,
  sampleIds: string[],
  personId: string | null
) {
  if (sampleIds.length === 0) {
    return;
  }
  db.delete(voiceProfiles)
    .where(inArray(voiceProfiles.sampleId, sampleIds))
    .run();
  if (personId !== null && personId !== "") {
    db.insert(voiceProfiles)
      .values(sampleIds.map((sampleId) => ({ personId, sampleId })))
      .run();
  }
}
