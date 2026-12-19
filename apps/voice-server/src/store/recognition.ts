import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  conversationJobs,
  transcripts,
} from "@voice/db/schema";
import { and, eq, gte, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import { assignmentSamples } from "./assignments";
import { isJobHeldSql } from "./held-jobs";

// Transcribed jobs with voice samples that a live conversation holds, each checked by its own turns.
export function sampledLiveJobs(db: Db) {
  return db
    .select({ jobId: transcripts.jobId })
    .from(transcripts)
    .where(
      and(
        sql`exists (select 1 from voice_samples s where s.job_id = ${transcripts.jobId})`,
        isJobHeldSql(sql`${transcripts.jobId}`)
      )
    )
    .all();
}

export function jobsInConversations(db: Db, holders: string[]) {
  return db
    .selectDistinct({ id: conversationJobs.jobId })
    .from(conversationJobs)
    .where(inArray(conversationJobs.conversationId, holders))
    .all();
}

export const unnamedAssignmentSamples = (db: Db) =>
  assignmentSamples(
    db,
    and(
      eq(assignments.source, "recognized"),
      inArray(assignments.status, ["unknown", "candidate"])
    )
  );
export const nearbyAssignmentSamples = (
  db: Db,
  unread: string[],
  minimum: number,
  margin: number
) =>
  assignmentSamples(
    db,
    and(
      inArray(assignments.jobId, unread),
      isNotNull(assignments.personId),
      isNull(assignments.candidates),
      eq(assignments.mixed, false),
      or(
        eq(assignments.source, "owner"),
        and(gte(assignments.score, minimum), gte(assignments.margin, margin))
      )
    )
  );
