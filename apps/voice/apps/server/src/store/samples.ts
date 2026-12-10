// Voice samples: the embeddings of a job's clean turns, and the evidence the owner's answers make of them.
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  conversationJobs,
  type ParsedTranscript,
  transcripts,
  voiceProfiles,
  voiceSamples,
} from "@voice/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { RECOGNITION } from "../shared/recognition";
import { speakerOf } from "./assignments";
import { logChange } from "./change-log";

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

// Why a turn can't be a voice sample, or null when it's clean: a speaker, long enough, no
// overlap with another speaker, no stretched word.
export function uncleanTurn(parsed: ParsedTranscript, index: number) {
  const { turns, words = [] } = parsed;
  const turn = turns[index];
  if (!turn?.speakerId) {
    return "turn has no speaker";
  }
  if (turn.end - turn.start < RECOGNITION.minTurnSeconds) {
    return "turn is too short";
  }
  const overlaps = turns.some(
    (o) =>
      o.speakerId !== turn.speakerId && o.start < turn.end && turn.start < o.end
  );
  if (overlaps) {
    return "turn overlaps another speaker";
  }
  const stretched = words.some(
    (w) =>
      w.start >= turn.start &&
      w.start < turn.end &&
      w.end - w.start > RECOGNITION.maxWordSeconds
  );
  return stretched ? "turn holds a stretched word" : null;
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
  if (personId) {
    db.insert(voiceProfiles)
      .values(sampleIds.map((sampleId) => ({ personId, sampleId })))
      .run();
  }
}
