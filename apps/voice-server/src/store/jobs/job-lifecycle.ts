import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { transcriptionJobs as jobs, transcripts } from "@voice/db/schema";
import { and, eq, inArray, or, sql } from "drizzle-orm";

import { logChange } from "../housekeeping/change-log";

export function insertJobTranscript(
  tx: Db,
  jobId: string,
  transcript: (typeof transcripts.$inferInsert)["parsed"],
  parserVersion: number,
  raw: unknown
) {
  return tx
    .insert(transcripts)
    .values({
      jobId,
      languageCode: transcript.languageCode,
      parsed: transcript,
      parserVersion,
      raw,
    })
    .run();
}

export function markExcerptAttempted(db: Db, jobId: string) {
  return db
    .update(transcripts)
    .set({ excerptsAttemptedAt: clock() })
    .where(eq(transcripts.jobId, jobId))
    .run();
}

// Called once at server startup when no sends are in flight in this process: fail any interrupted
// paid/unknown sends as possibly billed (never replay them), and requeue unbilled local speech
// claims that were cut off before paid dispatch.
export function settleInterruptedSends(db: Db) {
  return db.transaction((tx) => {
    const failed = tx
      .update(jobs)
      .set({
        error:
          "interrupted during paid transcription: it may have been billed, so it is not sent again",
        maybeBilled: true,
        state: "failed",
      })
      .where(
        and(
          sql`${jobs.state} = 'submitted'`,
          or(
            eq(jobs.maybeBilled, true),
            inArray(jobs.transcriber, ["scribe", "mai", "speech-mai"])
          )
        )
      )
      .returning({ id: jobs.id })
      .all();
    const requeued = tx
      .update(jobs)
      .set({
        error: "cut off at the speech service",
        requestSentAt: null,
        state: "queued",
      })
      .where(
        and(
          sql`${jobs.state} = 'submitted'`,
          eq(jobs.transcriber, "speech"),
          eq(jobs.maybeBilled, false)
        )
      )
      .returning({ id: jobs.id })
      .all();
    const touched = [...failed, ...requeued].map((j) => j.id);
    if (touched.length > 0) {
      logChange(tx, "job", touched);
    }
    return { failed: failed.length, requeued: requeued.length };
  });
}
