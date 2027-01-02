import type { Db } from "@voice/db";
import {
  speakerAssignments as assignments,
  conversationJobs,
  conversations,
  transcriptionJobs,
  transcripts,
  turns,
} from "@voice/db/schema";
import {
  and,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";

import { isJobHeldSql } from "../jobs/held-jobs";
import { assignmentSamples } from "./assignments";

export interface ExcerptJobMeta {
  captureEnd: Date | null;
  captureStart: Date | null;
  hasWake: boolean;
  id: string;
  sourceId: string | null;
}

// Pendant blocks cap at 2–5 min of speech; bounding following peer capture_end keeps the index scan local in long conversations.
const MAX_FOLLOWING_BLOCK_MS = 10 * 60_000;

const hasCaptureRange = (
  job: ExcerptJobMeta
): job is ExcerptJobMeta & {
  captureEnd: Date;
  captureStart: Date;
  sourceId: string;
} =>
  job.sourceId !== null &&
  job.sourceId !== "" &&
  job.captureStart !== null &&
  job.captureEnd !== null;

function holdingConversationSpans(db: Db, jobId: string) {
  return db
    .selectDistinct({
      end: conversations.captureEndedAt,
      id: conversations.id,
      start: conversations.captureStartedAt,
    })
    .from(turns)
    .innerJoin(
      conversations,
      and(
        isNull(conversations.retiredAt),
        lte(conversations.captureStartedAt, turns.startAt),
        gt(conversations.captureEndedAt, turns.startAt)
      )
    )
    .where(eq(turns.jobId, jobId))
    .all();
}

function heldBySpans(
  db: Db,
  jobIds: readonly string[],
  spans: readonly { end: Date; start: Date }[]
): Set<string> {
  if (jobIds.length === 0 || spans.length === 0) {
    return new Set();
  }
  // Unary `+` keeps SQLite on `turns(job_id)` instead of scanning `turns_start_at` over a long conversation.
  const inSpan = or(
    ...spans.map(
      (span) =>
        sql`+${turns.startAt} >= ${span.start.getTime()} and +${turns.startAt} < ${span.end.getTime()}`
    )
  );
  const rows = db
    .selectDistinct({ id: turns.jobId })
    .from(turns)
    .where(and(inArray(turns.jobId, [...jobIds]), inSpan))
    .all();
  return new Set(rows.map((r) => r.id));
}

export function readExcerptJob(db: Db, jobId: string): ExcerptJobMeta | null {
  const row = db
    .select({
      captureEnd: transcriptionJobs.captureEnd,
      captureStart: transcriptionJobs.captureStart,
      hasWake: sql<number>`json_extract(${transcriptionJobs.settings}, '$.wake') is not null`,
      id: transcriptionJobs.id,
      sourceId: transcriptionJobs.sourceId,
    })
    .from(transcriptionJobs)
    .where(eq(transcriptionJobs.id, jobId))
    .get();
  return row ? { ...row, hasWake: Boolean(row.hasWake) } : null;
}

export function jobsSharingLiveConversation(
  db: Db,
  jobId: string,
  candidateIds: readonly string[]
): Set<string> {
  if (candidateIds.length === 0) {
    return new Set();
  }
  return heldBySpans(db, candidateIds, holdingConversationSpans(db, jobId));
}

// Marked wake jobs in the same source and live conversation that `job` follows within `gapMs`.
export function readPrecedingWakePeers(
  db: Db,
  job: ExcerptJobMeta,
  gapMs: number,
  markedWakeIds: readonly string[],
  { sampledOnly = false }: { sampledOnly?: boolean } = {}
): { id: string }[] {
  if (!hasCaptureRange(job)) {
    return [];
  }
  const minEnd = new Date(job.captureStart.getTime() - gapMs);
  const wakePredicate =
    markedWakeIds.length > 0
      ? or(
          sql`json_extract(${transcriptionJobs.settings}, '$.wake') is not null`,
          inArray(transcriptionJobs.id, [...markedWakeIds])
        )
      : sql`json_extract(${transcriptionJobs.settings}, '$.wake') is not null`;
  const candidates = db
    .select({ id: transcriptionJobs.id })
    .from(transcriptionJobs)
    .where(
      and(
        eq(transcriptionJobs.sourceId, job.sourceId),
        gte(transcriptionJobs.captureEnd, minEnd),
        lte(transcriptionJobs.captureEnd, job.captureEnd),
        lte(transcriptionJobs.captureStart, job.captureStart),
        ne(transcriptionJobs.id, job.id),
        wakePredicate,
        sampledOnly
          ? sql`exists (select 1 from voice_samples s where s.job_id = ${transcriptionJobs.id})`
          : undefined
      )
    )
    .all();
  if (candidates.length === 0) {
    return [];
  }
  const held = heldBySpans(
    db,
    candidates.map((c) => c.id),
    holdingConversationSpans(db, job.id)
  );
  return candidates.filter((c) => held.has(c.id));
}

// Already-sampled jobs in the same source and live conversation that follow `wake` within `gapMs`.
export function readFollowingSampledPeers(
  db: Db,
  wake: ExcerptJobMeta,
  gapMs: number
): { id: string }[] {
  if (!hasCaptureRange(wake)) {
    return [];
  }
  const maxStart = new Date(wake.captureEnd.getTime() + gapMs);
  const maxEnd = new Date(maxStart.getTime() + MAX_FOLLOWING_BLOCK_MS);
  const candidates = db
    .select({ id: transcriptionJobs.id })
    .from(transcriptionJobs)
    .where(
      and(
        eq(transcriptionJobs.sourceId, wake.sourceId),
        gte(transcriptionJobs.captureEnd, wake.captureEnd),
        lte(transcriptionJobs.captureEnd, maxEnd),
        gte(transcriptionJobs.captureStart, wake.captureStart),
        lte(transcriptionJobs.captureStart, maxStart),
        ne(transcriptionJobs.id, wake.id),
        sql`exists (select 1 from voice_samples s where s.job_id = ${transcriptionJobs.id})`
      )
    )
    .all();
  if (candidates.length === 0) {
    return [];
  }
  const held = heldBySpans(
    db,
    candidates.map((c) => c.id),
    holdingConversationSpans(db, wake.id)
  );
  return candidates.filter((c) => held.has(c.id));
}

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
