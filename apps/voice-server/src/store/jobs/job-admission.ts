import type { Db } from "@voice/db";
import type {
  JobMap,
  PageRanges,
  TranscriptionSettings,
} from "@voice/db/schema";
import {
  hasRawPages,
  holdsPages,
  isOwnRecorder,
  isOwnRecorderSql,
  transcriptionJobs as jobs,
  sources,
  speechFragments,
} from "@voice/db/schema";
import type { Column, SQL } from "drizzle-orm";
import { and, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";

import { captureRange } from "../../shared/index";
import type { AudioStore } from "../audio/audio-store";
import { logChange } from "../housekeeping/change-log";
import { reportError } from "../housekeeping/error-reporting";
import { ledgerPages, reopenReleased } from "./held-pages";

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

function unscopedPendantSourceId(sourceId: string): string | null {
  if (sourceId.startsWith("omi-pendant-")) {
    return "omi-pendant";
  }
  if (sourceId.startsWith("limitless-pendant-")) {
    return "limitless-pendant";
  }
  return null;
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
  // Two recorders' audio never cover each other: either may hold what the other missed.
  if (isOwnRecorder(sourceId)) {
    return false;
  }
  // Upgrading from the unscoped fixed pendant source ID (`omi-pendant` / `limitless-pendant`) to a per-device ID
  // must still treat those prior jobs as covering overlapping audio so nothing is billed twice, while two distinct
  // per-device iPhones (`omi-pendant-aaa` vs `omi-pendant-bbb`) never block each other (#4913).
  const unscopedId = unscopedPendantSourceId(sourceId);
  const [hit] = db.all(sql`
    select 1 from transcription_jobs j, json_each(j.map, '$.segments') s,
      json_each(${JSON.stringify(map.segments)}) b
    where j.state in ('completed', 'submitted')
      and coalesce(j.source_id, '') not like 'import:%'
      and not ${sql.raw(isOwnRecorderSql("coalesce(j.source_id, '')"))}
      and (
        (
          (j.source_id is null or j.source_id = ${sourceId})
          and (j.pages is null
            or j.created_at < (select handed_over_at from sources where id = ${sourceId}))
        )
        or (${unscopedId} is not null and j.source_id = ${unscopedId})
      )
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
    const [job] = tx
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
      .all();
    if (job === undefined) {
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
      reopenReleased(tx, taken);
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
  if (gone?.key !== null && gone?.key !== undefined && gone.key.length > 0) {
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
    blocks: [...held, ...open, ...ledgerPages(db, sourceId, from)].flatMap(
      ({ pages }) => (pages ? [{ pages }] : [])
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
      return undefined;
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
  let hasMore = true;
  while (hasMore) {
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
    hasMore = rows.length === limit;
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
  upload: BlockIdentity & { id?: string },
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
