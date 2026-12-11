import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { transcripts } from "@voice/db/schema";
import { eq } from "drizzle-orm";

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
