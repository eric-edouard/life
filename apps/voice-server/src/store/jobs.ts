import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type {
  JobMap,
  PageRanges,
  TranscriptionSettings,
} from "@voice/db/schema";
import {
  computerOfSql,
  hasRawPages,
  holdsPages,
  isComputer,
  transcriptionJobs as jobs,
  sources,
  speechFragments,
  transcriptionJobs,
  transcripts,
  unfinishedJobStates,
  waitsForCredits,
} from "@voice/db/schema";
import type { Column, SQL } from "drizzle-orm";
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

import { captureRange } from "../shared/index";
import type { AudioStore } from "./audio-store";
import { logChange } from "./change-log";
import { reportError } from "./error-reporting";
import { isJobHeldSql } from "./held-jobs";
import type { WakeMark } from "./job-claim";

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
    const moved = tx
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
      .get();
    if (moved) {
      logChange(tx, "job", send.id);
    }
    return Boolean(moved);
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

export interface BlockIdentity {
  audioSha256: string;
  map: JobMap;
  pages: PageRanges;
  sourceId: string;
}
export function holderOf(
  db: Pick<Db, "all">,
  { audioSha256, pages, sourceId }: Omit<BlockIdentity, "map">,
  own: string[] = []
) {
  const wanted = JSON.stringify(pages);
  const holds = (table: string) =>
    sql`source_id = ${sourceId} and ${holdsPages(table, pages)}`;
  const [holder] = db.all<{
    id: string;
    kind: "fragment" | "job";
    same: number;
  }>(sql`
    select 'job' as kind, id, 0 as same from transcription_jobs where ${holds("transcription_jobs")}
    union all
    select 'fragment', id, audio_sha256 = ${audioSha256} and pages = ${wanted}
    from speech_fragments
    where ${holds("speech_fragments")}
      and id not in (select value from json_each(${JSON.stringify(own)}))
    order by same desc limit 1`);
  return holder ? { ...holder, same: Boolean(holder.same) } : null;
}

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

export interface AdmissionRequest extends BlockIdentity {
  endedOnSilence: boolean;
  // Where the audio is in the audio store, stored before admission.
  objectKey: string;
  // Measured by the server from the audio.
  preparedDurationSeconds: number;
  settings: TranscriptionSettings;
}
export const QUIET_RANGES_FROM = Date.parse("2026-10-10T07:14:59.703Z");
export const BOUGHT_OVERLAP_MS = 2000;
// A computer's transcript covers a Pendant's fragment once its words are in and one computer heard all of it but
// `BOUGHT_OVERLAP_MS`: a covered fragment's audio is dropped, so what he said beside the call is never lost with it. The
// call paid for twice is the lesser harm; Life hides the Pendant's copy (`heard_turns`).
function isCoveredByComputer(
  db: Pick<Db, "all">,
  map: JobMap,
  range: { end: number; start: number }
) {
  const kept = map.segments.reduce((sum, [from, to]) => sum + to - from, 0);
  const [heard] = db.all<{ ms: number | null }>(sql`
    select sum(min(b.value ->> 1, s.value ->> 1) - max(b.value ->> 0, s.value ->> 0)) as ms
    from transcription_jobs j, json_each(j.map, '$.segments') s,
      json_each(${JSON.stringify(map.segments)}) b
    where j.state = 'completed' and j.source_id >= 'computer:' and j.source_id < 'computer;'
      and j.capture_start < ${range.end} and j.capture_end > ${range.start}
      and b.value ->> 0 < s.value ->> 1 and s.value ->> 0 < b.value ->> 1
      and exists (select 1 from turns t where t.job_id = j.id)
    group by j.source_id order by ms desc limit 1`);
  const ms = heard?.ms ?? 0;
  // The half: of a fragment shorter than what may be left over, some must have been heard too.
  return ms * 2 >= kept && ms > 0 && kept - ms <= BOUGHT_OVERLAP_MS;
}
export function alreadyBought(
  db: Pick<Db, "all">,
  map: JobMap,
  sourceId: string
) {
  const range = captureRange(map);
  if (!range) {
    return false;
  }
  // A computer hears both sides of a call and a Pendant only the room: no Pendant's job covers it.
  if (isComputer(sourceId)) {
    return false;
  }
  if (isCoveredByComputer(db, map, range)) {
    return true;
  }
  const [hit] = db.all(sql`
    select 1 from transcription_jobs j, json_each(j.map, '$.segments') s,
      json_each(${JSON.stringify(map.segments)}) b
    where j.state in ('completed', 'submitted')
      and coalesce(j.source_id, '') not like 'import:%'
      and coalesce(j.source_id, '') not like 'computer:%'
      and (j.pages is null or j.source_id is not ${sourceId}
        or j.created_at < (select handed_over_at from sources where id = ${sourceId}))
      and j.capture_start < ${range.end} and j.capture_end > ${range.start}
      and min(b.value ->> 1, s.value ->> 1)
        - max(b.value ->> 0, s.value ->> 0) > ${BOUGHT_OVERLAP_MS}
    limit 1`);
  return hit !== undefined;
}
export function bought(db: Db, map: JobMap, sourceId: string) {
  const start = captureRange(map)?.start ?? Number.POSITIVE_INFINITY;
  return start < QUIET_RANGES_FROM || alreadyBought(db, map, sourceId);
}
export type AdmissionPrice = (req: AdmissionRequest) => {
  billableSeconds: number;
  settingsHash: string;
};
export function admit(
  db: Db,
  req: AdmissionRequest,
  own: string[],
  price: AdmissionPrice
) {
  return db.transaction((tx) => {
    if (holderOf(tx, req, own)) {
      throw new Error("its pages are held already");
    }
    const range = captureRange(req.map);
    const job = tx
      .insert(jobs)
      .values({
        ...req,
        ...price(req),
        captureEnd: range && new Date(range.end),
        captureStart: range && new Date(range.start),
        // New work starts local. Only a paid dispatch may assign a cloud provider.
        transcriber: "speech",
      })
      .returning()
      .get();
    if (!job) {
      throw new Error("admission write lost");
    }
    const taken = tx
      .update(speechFragments)
      .set({ jobId: job.id, objectKey: null })
      .where(
        and(
          inArray(speechFragments.id, own),
          isNotNull(speechFragments.objectKey)
        )
      )
      .returning({ id: speechFragments.id })
      .all();
    if (taken.length < own.length) {
      throw new Error("fragments taken or withdrawn meanwhile");
    }
    logChange(tx, "job", job.id);
    return job;
  });
}
export interface Withdrawn {
  ids: string[];
  key: string | null;
  pages: PageRanges | null;
  sourceId: string | null;
}
export async function withdrawRows(
  db: Db,
  audio: AudioStore,
  take: (tx: Db) => Withdrawn | undefined
) {
  const gone = db.transaction((tx) => {
    const taken = take(tx);
    const first = taken?.pages?.[0]?.[0];
    if (taken && first !== undefined) {
      logChange(
        tx,
        "withdrawn",
        taken.ids.map((id) => `${id}:${first}:${taken.sourceId ?? ""}`)
      );
      // A raw-page source is cut here, not on a phone: its cursor moves back (page-processing.ts).
      tx.update(sources)
        .set({
          pagesCutFrom: sql`min(coalesce(${sources.pagesCutFrom}, ${first}), ${first})`,
        })
        .where(and(eq(sources.id, taken.sourceId ?? ""), hasRawPages()))
        .run();
    }
    return taken;
  });
  if (gone?.key) {
    await audio
      .delete(gone.key)
      .catch((error: unknown) => reportError(db, "withdrawn delete", error));
  }
  return gone !== undefined;
}
export function sourcePages(db: Db, sourceId: string, from = 0) {
  const source = db
    .select({
      handedOverAt: sources.handedOverAt,
      sentThrough: sources.sentThrough,
    })
    .from(sources)
    .where(eq(sources.id, sourceId))
    .get();
  const held = db
    .select({ pages: jobs.pages })
    .from(jobs)
    .where(and(eq(jobs.sourceId, sourceId), sql`${jobs.lastPage} >= ${from}`))
    .all();
  const open = db
    .select({ pages: speechFragments.pages })
    .from(speechFragments)
    .where(
      and(
        eq(speechFragments.sourceId, sourceId),
        sql`${speechFragments.lastPage} >= ${from}`,
        isNull(speechFragments.jobId)
      )
    )
    .all();
  return {
    blocks: [...held, ...open].flatMap(({ pages }) =>
      pages ? [{ pages }] : []
    ),
    handedOver: Boolean(source?.handedOverAt),
    sentThrough: source?.sentThrough?.toISOString() ?? null,
  };
}
export const withdrawJob = (db: Db, audio: AudioStore, jobId: string) =>
  withdrawRows(db, audio, (tx) => {
    const row = tx
      .select({
        key: jobs.objectKey,
        pages: jobs.pages,
        sourceId: jobs.sourceId,
      })
      .from(jobs)
      .where(and(eq(jobs.id, jobId), sql`${jobs.state} = 'queued'`))
      .get();
    if (!row) {
      return;
    }
    const fragments = tx
      .delete(speechFragments)
      .where(eq(speechFragments.jobId, jobId))
      .returning({ id: speechFragments.id })
      .all();
    tx.delete(jobs).where(eq(jobs.id, jobId)).run();
    return { ...row, ids: [jobId, ...fragments.map((f) => f.id)] };
  });

export function* openFragments(
  db: Db,
  limit = 128
): Generator<{
  fragment: typeof speechFragments.$inferSelect;
  heard: Date | null;
  sent: Date | null;
}> {
  let after: { sourceId: string; captureStart: Date; id: string } | undefined;
  while (true) {
    const rows = db
      .select({
        fragment: speechFragments,
        heard: sources.heardThrough,
        sent: sources.sentThrough,
      })
      .from(speechFragments)
      .leftJoin(sources, eq(sources.id, speechFragments.sourceId))
      .where(
        and(
          isNotNull(speechFragments.objectKey),
          after
            ? sql`(${speechFragments.sourceId}, ${speechFragments.captureStart}, ${speechFragments.id}) > (${after.sourceId}, ${after.captureStart.getTime()}, ${after.id})`
            : undefined
        )
      )
      .orderBy(
        speechFragments.sourceId,
        speechFragments.captureStart,
        speechFragments.id
      )
      .limit(limit)
      .all();
    yield* rows;
    if (rows.length < limit) {
      return;
    }
    after = rows.at(-1)?.fragment;
  }
}

export const coverFragment = (db: Db, fragment: { id: string }) =>
  db
    .update(speechFragments)
    .set({ objectKey: null })
    .where(
      and(
        eq(speechFragments.id, fragment.id),
        isNotNull(speechFragments.objectKey)
      )
    )
    .returning({ id: speechFragments.id })
    .get();

export const takeOpenFragment = (tx: Db, fragment: { id: string }) =>
  tx
    .delete(speechFragments)
    .where(
      // Still open: neither in a job nor covered by a cut racing this one.
      and(
        eq(speechFragments.id, fragment.id),
        isNull(speechFragments.jobId),
        isNotNull(speechFragments.objectKey)
      )
    )
    .returning({
      key: speechFragments.objectKey,
      pages: speechFragments.pages,
      sourceId: speechFragments.sourceId,
    })
    .get();

export const fragmentRow = (db: Db, holder: { id: string }) =>
  db
    .select()
    .from(speechFragments)
    .where(eq(speechFragments.id, holder.id))
    .get();

export const insertFragment = (
  tx: Db,
  upload: BlockIdentity,
  range: { start: number; end: number },
  key: string
) =>
  tx
    .insert(speechFragments)
    .values({
      ...upload,
      captureEnd: new Date(range.end),
      captureStart: new Date(range.start),
      objectKey: key,
    })
    .returning()
    .get();

export const fragmentWithObject = (db: Db, key: string) =>
  db
    .select({ id: speechFragments.id })
    .from(speechFragments)
    .where(eq(speechFragments.objectKey, key))
    .get();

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
        eq(jobs.state, "completed"),
        isNotNull(jobs.pages),
        gt(jobs.completedAt, since)
      )
    )
    .all();

export const jobsHoldingPage = (
  db: Pick<Db, "select">,
  sourceId: string,
  was: { firstPage: number }
) =>
  db
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.sourceId, sourceId),
        ne(jobs.state, "failed"),
        holdsPages("transcription_jobs", [[was.firstPage, was.firstPage]])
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
  (match.requestId
    ? db.query.transcriptionJobs
        .findFirst({
          where: eq(jobs.providerRequestId, match.requestId),
        })
        .sync()
    : undefined) ?? (match.jobId ? getJob(db, match.jobId) : undefined);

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
        sql`(${sql.raw(computerOfSql("source_id"))}) is ${isComputer(c.sourceId) ? c.sourceId : null}`
      )
    )
    .all();

export const heldPagesNear = (
  db: Db,
  sourceId: string,
  wanted: PageRanges,
  near: (start: Column, end: Column) => SQL | undefined
) => [
  ...db
    .select({ pages: jobs.pages })
    .from(jobs)
    .where(
      and(
        eq(jobs.sourceId, sourceId),
        near(jobs.captureStart, jobs.captureEnd),
        holdsPages("transcription_jobs", wanted)
      )
    )
    .all(),
  ...db
    .select({ pages: speechFragments.pages })
    .from(speechFragments)
    .where(
      and(
        eq(speechFragments.sourceId, sourceId),
        isNull(speechFragments.jobId),
        near(speechFragments.captureStart, speechFragments.captureEnd),
        holdsPages("speech_fragments", wanted)
      )
    )
    .all(),
];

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
