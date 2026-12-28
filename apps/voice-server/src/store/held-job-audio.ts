// Jobs that only the words are kept of: their audio waits in the holding store until it was heard, then goes for good
// (keeping/words-only.ts). One clip of each named person's voice stays in the archive (`voice_clips`), so a new recognition
// model can learn them again.
import type { Db } from "@voice/db";
import {
  transcripts,
  transcriptionJobs,
  voiceClips,
  voiceSamples,
} from "@voice/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";

import { logChange } from "./change-log";
import { isInHoldingSql } from "./held-keys";

/** Every job whose audio waits in the holding store, and when its voices were read. */
// ponytail: walks the jobs, asked every 5 minutes once only words were ever kept; an index when that shows.
export const jobsWithHeldAudio = (db: Db) =>
  db
    .select({
      createdAt: transcriptionJobs.createdAt,
      id: transcriptionJobs.id,
      key: transcriptionJobs.objectKey,
      state: transcriptionJobs.state,
      voicesReadAt: transcripts.excerptsAt,
    })
    .from(transcriptionJobs)
    .leftJoin(transcripts, eq(transcripts.jobId, transcriptionJobs.id))
    .where(isInHoldingSql(transcriptionJobs.objectKey))
    .all();

export type PersonClip = Omit<
  typeof voiceClips.$inferInsert,
  "approvalId" | "jobId" | "personId"
> & { personId: string };

const clipOf = (db: Db, personId: string) =>
  db.select().from(voiceClips).where(eq(voiceClips.personId, personId)).get();

/**
 * Keeps a job's clips, each unless its person has a longer one, and lets its audio go. The row first, then the file, for
 * the caller to delete. A job still queued fails: nobody can hear it any more.
 */
export const forgetJobAudio = (
  db: Db,
  { id, key }: { id: string; key: string },
  clips: PersonClip[]
) =>
  db.transaction((tx) => {
    for (const clip of clips) {
      const kept = clipOf(tx, clip.personId);
      if (!kept || kept.durationSeconds <= clip.durationSeconds) {
        tx.delete(voiceClips)
          .where(eq(voiceClips.personId, clip.personId))
          .run();
        tx.insert(voiceClips)
          .values({ ...clip, jobId: id })
          .run();
      }
    }
    const own = and(
      eq(transcriptionJobs.id, id),
      eq(transcriptionJobs.objectKey, key)
    );
    const failed = tx
      .update(transcriptionJobs)
      .set({ error: "its audio wasn't kept", state: "failed" })
      .where(and(own, sql`${transcriptionJobs.state} = 'queued'`))
      .returning({ id: transcriptionJobs.id })
      .all();
    tx.update(transcriptionJobs).set({ objectKey: null }).where(own).run();
    logChange(
      tx,
      "job",
      failed.map((job) => job.id)
    );
  });

/** Two people are one: the longer of their clips stays. */
export function mergeVoiceClips(tx: Db, intoId: string, fromId: string) {
  const from = clipOf(tx, fromId);
  if (
    from &&
    (clipOf(tx, intoId)?.durationSeconds ?? 0) < from.durationSeconds
  ) {
    tx.delete(voiceClips).where(eq(voiceClips.personId, intoId)).run();
    tx.update(voiceClips)
      .set({ personId: intoId })
      .where(eq(voiceClips.id, from.id))
      .run();
  }
}

/** The owner said who these samples are: a clip cut from one of their turns for somebody else was never theirs. */
export function dropMisnamedClips(
  tx: Db,
  sampleIds: string[],
  personId: string | null
) {
  const turns = new Set(
    tx
      .select({ embedding: voiceSamples.embedding })
      .from(voiceSamples)
      .where(inArray(voiceSamples.id, sampleIds))
      .all()
      .map(({ embedding }) => embedding.join(","))
  );
  // A clip has its whole turn's embedding (keeping/words-only.ts), which tells the turn.
  for (const clip of tx.select().from(voiceClips).all()) {
    if (
      clip.personId !== null &&
      clip.personId !== personId &&
      clip.embeddings.some((embedding) => turns.has(embedding.join(",")))
    ) {
      tx.delete(voiceClips).where(eq(voiceClips.id, clip.id)).run();
    }
  }
}
