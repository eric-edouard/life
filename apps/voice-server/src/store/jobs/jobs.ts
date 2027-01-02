import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import {
  isOwnRecorder,
  ownRecorderOfSql,
  transcriptionJobs as jobs,
  transcriptionJobs,
  transcripts,
  unfinishedJobStates,
  waitsForCredits,
} from "@voice/db/schema";
import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  min,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";

import { logChange } from "../housekeeping/change-log";
import { isJobHeldSql } from "./held-jobs";
import type { WakeMark } from "./job-claim";

export {
  type AdmissionPrice,
  admit,
  type BlockIdentity,
  bought,
  coverFragment,
  fragmentRow,
  fragmentWithObject,
  heldPagesNear,
  holderOf,
  insertFragment,
  jobsHoldingPage,
  openFragments,
  QUIET_RANGES_FROM,
  sourcePages,
  takeOpenFragment,
  withdrawJob,
  withdrawRows,
} from "./job-admission";

// One send of a job: the row as it was read, `requestSentAt` set when it left: to the speech
// service at its claim, to MAI at its POST. A queued job picked for MAI is one not sent yet.
export type Send = Pick<
  typeof jobs.$inferSelect,
  "attempts" | "id" | "requestSentAt" | "state"
>;
// The one way a picked or submitted job changes: only while it is still the send that was read, so
// a stale reader (a reconcile that read before a retry) never moves a newer
// send; the feed hears of it. False when the job had moved on. Only a queued job picked for MAI
// is matched as queued: every other change needs it still submitted, so a settled job never reopens.
export function onSend(
  db: Db,
  send: Send,
  set: SQLiteUpdateSetSource<typeof jobs>
) {
  return db.transaction((tx) => {
    const [moved] = tx
      .update(jobs)
      .set(set)
      .where(
        and(
          eq(jobs.id, send.id),
          eq(jobs.state, send.state === "queued" ? "queued" : "submitted"),
          send.requestSentAt
            ? eq(jobs.requestSentAt, send.requestSentAt)
            : isNull(jobs.requestSentAt)
        )
      )
      .returning({ id: jobs.id })
      .all();
    if (moved !== undefined) {
      logChange(tx, "job", send.id);
    }
    return moved !== undefined;
  });
}

// The audio store key of a job's audio, if it has one.
export const readJobObjectKey = (db: Db, jobId: string) =>
  db.query.transcriptionJobs
    .findFirst({
      columns: { objectKey: true },
      where: (j, { eq: is }) => is(j.id, jobId),
    })
    .sync()?.objectKey;

/** Decide a retry against the durable current send, inside its write transaction. */
export function changeUnbilledSend(
  db: Db,
  send: Send,
  change: SQLiteUpdateSetSource<typeof jobs>,
  billedError: string | null
) {
  return db.transaction((tx) => {
    const row = tx
      .select({ maybeBilled: jobs.maybeBilled })
      .from(jobs)
      .where(eq(jobs.id, send.id))
      .get();
    const refused = Boolean(row?.maybeBilled);
    const changed = onSend(
      tx,
      send,
      refused ? { error: billedError, state: "failed" } : change
    );
    if (!changed) {
      return null;
    }
    return refused || change.state === "failed"
      ? ("failed" as const)
      : ("retried" as const);
  });
}

export interface SubmittedPosition {
  id: string;
  requestSentAt: Date | null;
}
/** Keyset paging keeps unanswered old sends from starving the rest of the queue. */
export const submittedJobs = (
  db: Db,
  limit: number,
  after: SubmittedPosition | null = null
) =>
  db
    .select()
    .from(jobs)
    .where(
      and(
        sql`${jobs.state} = 'submitted'`,
        after
          ? or(
              after.requestSentAt
                ? gt(jobs.requestSentAt, after.requestSentAt)
                : isNotNull(jobs.requestSentAt),
              and(
                after.requestSentAt
                  ? eq(jobs.requestSentAt, after.requestSentAt)
                  : isNull(jobs.requestSentAt),
                gt(jobs.id, after.id)
              )
            )
          : undefined
      )
    )
    .orderBy(jobs.requestSentAt, jobs.id)
    .limit(limit)
    .all();

export const hasJobAudio = (db: Db, key: string) =>
  Boolean(
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(eq(jobs.objectKey, key))
      .limit(1)
      .get()
  );

export const claimForSpeech = (
  tx: Db,
  at: Date,
  go: { id: string }[],
  transcriber: "speech"
) =>
  tx
    .update(jobs)
    .set({
      lastAttemptAt: at,
      requestSentAt: at,
      state: "submitted",
      transcriber,
    })
    .where(
      and(
        inArray(
          jobs.id,
          go.map((j) => j.id)
        ),
        sql`${jobs.state} = 'queued'`
      )
    )
    .returning()
    .all();

export const completeJobRow = (
  tx: Db,
  job: { id: string },
  match: { requestId?: string | undefined },
  transcriptionId: string | null,
  billing: Partial<
    Pick<typeof jobs.$inferInsert, "billableSeconds" | "error" | "maybeBilled">
  >
) =>
  tx
    .update(jobs)
    .set({
      completedAt: clock(),
      error: null,
      providerRequestId: sql`coalesce(${jobs.providerRequestId}, ${match.requestId ?? null})`,
      providerTranscriptionId: sql`coalesce(${jobs.providerTranscriptionId}, ${transcriptionId})`,
      state: "completed",
      ...billing,
    })
    .where(and(eq(jobs.id, job.id), ne(jobs.state, "completed")))
    .returning({ id: jobs.id })
    .get();

export const jobTranscriptRow = (tx: Pick<Db, "select">, jobId: string) =>
  tx
    .select({
      language: transcripts.languageCode,
      map: jobs.map,
      parsed: transcripts.parsed,
      raw: transcripts.raw,
      version: transcripts.parserVersion,
    })
    .from(jobs)
    .innerJoin(transcripts, eq(transcripts.jobId, jobs.id))
    .where(eq(jobs.id, jobId))
    .get();

export const releaseCreditWaits = (db: Db) =>
  db
    .update(jobs)
    .set({ error: null, nextAttemptAt: null })
    .where(
      and(
        waitsForCredits(),
        isNull(jobs.requestSentAt),
        eq(jobs.maybeBilled, false)
      )
    )
    .returning({ id: jobs.id })
    .all();

export const completedJobTimes = (db: Db, since: Date) =>
  db
    .select({
      completedAt: jobs.completedAt,
      createdAt: jobs.createdAt,
      speechEnd: jobs.captureEnd,
    })
    .from(jobs)
    .where(
      and(
        // Unary `+` keeps SQLite on the day's `completed_at`, not on every completed job ever.
        sql`+${jobs.state} = 'completed'`,
        isNotNull(jobs.pages),
        gt(jobs.completedAt, since)
      )
    )
    .all();

// Submitted jobs holding a MAI concurrency slot until settled: any MAI/routed-MAI send, any
// unresolved historical Scribe send, or any send marked maybeBilled. Pure local speech claims
// (`transcriber = 'speech'` and `maybe_billed = 0`) hold none.
export const atMai = (db: Db) =>
  db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        sql`${jobs.state} = 'submitted'`,
        or(
          eq(jobs.maybeBilled, true),
          inArray(jobs.transcriber, ["mai", "speech-mai", "scribe"])
        )
      )
    )
    .all()
    .map((job) => job.id);

export type Job = typeof jobs.$inferSelect;
export const getJob = (db: Db, id: string) =>
  db.query.transcriptionJobs.findFirst({ where: eq(jobs.id, id) }).sync();
export interface ProviderMatch {
  jobId?: string | null;
  requestId?: string | undefined;
  // The send the webhook answers: its POST's instant, absent before 20 Nov 2026.
  sentAt?: number | null;
}
export const findJob = (db: Db, match: ProviderMatch) =>
  (match.requestId !== undefined && match.requestId !== ""
    ? db.query.transcriptionJobs
        .findFirst({
          where: eq(jobs.providerRequestId, match.requestId),
        })
        .sync()
    : undefined) ??
  (match.jobId !== undefined && match.jobId !== null && match.jobId !== ""
    ? getJob(db, match.jobId)
    : undefined);

export const settledSpendingJobs = (
  db: Db,
  from: Date,
  to: Date,
  Unsettled: readonly (typeof jobs.$inferSelect.state)[]
) =>
  db
    .select({
      admittedAt: transcriptionJobs.admittedAt,
      requestSentAt: transcriptionJobs.requestSentAt,
      billableSeconds: transcriptionJobs.billableSeconds,
      maybeBilled: transcriptionJobs.maybeBilled,
      seconds: transcriptionJobs.preparedDurationSeconds,
      state: transcriptionJobs.state,
      transcriber: transcriptionJobs.transcriber,
    })
    .from(transcriptionJobs)
    .where(
      and(
        gte(transcriptionJobs.admittedAt, from),
        lt(transcriptionJobs.admittedAt, to),
        notInArray(transcriptionJobs.state, [...Unsettled]),
        or(ne(transcriptionJobs.state, "failed"), transcriptionJobs.maybeBilled)
      )
    )
    .all();

export const unsettledSpendingJobs = (
  db: Db,
  from: Date,
  to: Date,
  Unsettled: readonly (typeof jobs.$inferSelect.state)[]
) =>
  db
    .select({ n: count() })
    .from(transcriptionJobs)
    .where(
      and(
        gte(transcriptionJobs.admittedAt, from),
        lt(transcriptionJobs.admittedAt, to),
        inArray(transcriptionJobs.state, Unsettled)
      )
    )
    .get()?.n ?? 0;

export const jobAudioMap = (db: Db, jobId: string) =>
  db
    .select({ key: transcriptionJobs.objectKey, map: transcriptionJobs.map })
    .from(transcriptionJobs)
    .where(eq(transcriptionJobs.id, jobId))
    .get();

// The completed jobs of one source whose audio was stored, with their time maps.
export const storedJobAudioOfSource = (db: Db, sourceId: string) =>
  db
    .select({
      id: jobs.id,
      key: jobs.objectKey,
      map: jobs.map,
      sha256: jobs.audioSha256,
    })
    .from(jobs)
    .where(
      and(
        eq(jobs.sourceId, sourceId),
        eq(jobs.state, "completed"),
        isNotNull(jobs.objectKey)
      )
    )
    .all();

export const earliestBusyCapture = (
  db: Db,
  c: { captureEndedAt: Date; captureStartedAt: Date; sourceId: string | null }
) =>
  db
    .select({ at: min(jobs.captureStart) })
    .from(jobs)
    .where(
      and(
        inArray(jobs.state, unfinishedJobStates),
        lt(jobs.captureStart, c.captureEndedAt),
        gt(jobs.captureEnd, c.captureStartedAt),
        sql`(${sql.raw(ownRecorderOfSql("source_id"))}) is ${isOwnRecorder(c.sourceId) ? c.sourceId : null}`
      )
    )
    .all();

export const readJobExcerptAudio = (db: Db, jobId: string) =>
  db
    .select({
      captureEnd: transcriptionJobs.captureEnd,
      cutAt: transcripts.excerptsAt,
      map: transcriptionJobs.map,
      objectKey: transcriptionJobs.objectKey,
      sourceId: transcriptionJobs.sourceId,
    })
    .from(transcripts)
    .innerJoin(transcriptionJobs, eq(transcriptionJobs.id, transcripts.jobId))
    .where(eq(transcripts.jobId, jobId))
    .get();

export const readPendingJobExcerpts = (db: Db, limit = 50) =>
  db
    .select({ id: transcripts.jobId })
    .from(transcripts)
    .innerJoin(transcriptionJobs, eq(transcriptionJobs.id, transcripts.jobId))
    .where(
      and(
        isNull(transcripts.excerptsAt),
        isNotNull(transcriptionJobs.objectKey),
        isJobHeldSql(sql`${transcripts.jobId}`)
      )
    )
    .orderBy(
      asc(transcripts.excerptsAttemptedAt),
      asc(transcripts.createdAt),
      asc(transcripts.jobId)
    )
    .limit(limit)
    .all();

export const readJobsByIds = (db: Db, ids: string[]) =>
  ids.length > 0
    ? db.select().from(jobs).where(inArray(jobs.id, ids)).all()
    : [];

/**
 * Persists the matched on-device wake interval on a job's settings JSON, with where his speech after it ended, and
 * emits a feed change. Without `start` and `end`, only the end of the speech: his phone's word came after the job was
 * done. A request that closed stays closed there.
 */
export const recordJobWake = (
  db: Db,
  id: string,
  { closed, speechEnd, ...range }: Partial<Omit<WakeMark, "sourceId">>
): void => {
  db.transaction((tx) => {
    const settings = tx
      .select({ settings: jobs.settings })
      .from(jobs)
      .where(eq(jobs.id, id))
      .get()?.settings;
    const { end = settings?.wake?.end, start = settings?.wake?.start } = range;
    if (
      !settings ||
      end === undefined ||
      start === undefined ||
      settings.wake?.closed === true
    ) {
      return;
    }
    const wake = {
      end,
      start,
      ...(speechEnd !== undefined && { speechEnd }),
      ...(closed === true && { closed }),
    };
    tx.update(jobs)
      .set({ settings: { ...settings, wake } })
      .where(eq(jobs.id, id))
      .run();
    logChange(tx, "job", id);
  });
};
