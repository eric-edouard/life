import { DAY, MIN } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import {
  hasRawPages,
  isPendant,
  sources,
  timelineSpans,
} from "@voice/db/schema";
import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";

import type { SpanFacts } from "../../shared/index";
import { unioned } from "../../shared/index";
import { markDirty } from "../audio/sources";
import { jobsHoldingPage } from "../jobs/jobs";
import { overlapping } from "./grouping";

export function movedUnderJobs(
  db: Pick<Db, "select">,
  sourceId: string,
  old: { firstPage: number; startAt: Date }[],
  spans: { firstPage: number; startAt: string }[]
) {
  const moved: { jobId: string; ms: number }[] = [];
  for (const was of old) {
    const now = spans.find((s) => s.firstPage === was.firstPage);
    const ms = now ? Date.parse(now.startAt) - was.startAt.getTime() : 0;
    if (Math.abs(ms) > 1000) {
      const held = jobsHoldingPage(db, sourceId, was);
      moved.push(...held.map(({ id }) => ({ jobId: id, ms })));
    }
  }
  return moved;
}

export function saveSpans(tx: Db, sourceId: string, spans: SpanFacts[]) {
  const pages = spans.map((s) => s.firstPage);
  const old =
    pages.length === 0
      ? []
      : tx
          .select({
            endAt: timelineSpans.endAt,
            firstPage: timelineSpans.firstPage,
            startAt: timelineSpans.startAt,
          })
          .from(timelineSpans)
          .where(
            and(
              eq(timelineSpans.sourceId, sourceId),
              inArray(timelineSpans.firstPage, pages)
            )
          )
          .all();
  for (const { firstPage, startAt, endAt, ...facts } of spans) {
    const row = { endAt: new Date(endAt), facts, startAt: new Date(startAt) };
    tx.insert(timelineSpans)
      .values({ ...row, firstPage, sourceId })
      .onConflictDoUpdate({
        set: row,
        target: [timelineSpans.sourceId, timelineSpans.firstPage],
      })
      .run();
  }
  const edges = [
    ...spans.flatMap((s) => [Date.parse(s.startAt), Date.parse(s.endAt)]),
    ...old.flatMap((o) => [o.startAt.getTime(), o.endAt.getTime()]),
  ];
  if (edges.length > 0) {
    markDirty(tx, [sourceId], [Math.min(...edges), Math.max(...edges)]);
  }
  return movedUnderJobs(tx, sourceId, old, spans);
}

export const STRETCH_GAP = MIN;

export const LONGEST_SPAN = 7 * DAY;

export function recorded(db: Pick<Db, "select">, from: Date, to: Date) {
  const pendants = () =>
    db
      .select({ endAt: timelineSpans.endAt, startAt: timelineSpans.startAt })
      .from(timelineSpans)
      .innerJoin(sources, eq(sources.id, timelineSpans.sourceId));
  const first = pendants()
    .where(isPendant)
    .orderBy(asc(timelineSpans.startAt))
    .limit(1)
    .get();
  const spans = pendants()
    .where(
      and(
        isPendant,
        overlapping(timelineSpans.startAt, timelineSpans.endAt, {
          cut: from.getTime(),
          stop: to.getTime(),
        }),
        gte(timelineSpans.startAt, new Date(from.getTime() - LONGEST_SPAN))
      )
    )
    .all();
  return {
    since: first?.startAt.toISOString() ?? null,
    // The union joins what overlaps or touches: each end is pushed out by the gap for it, then brought back.
    stretches: unioned(
      spans.map((s) => [s.startAt.getTime(), s.endAt.getTime() + STRETCH_GAP])
    ).map(([start, end]) => ({
      endAt: new Date(end - STRETCH_GAP).toISOString(),
      startAt: new Date(start).toISOString(),
    })),
  };
}

export function saveTimeline(
  db: Db,
  sourceId: string,
  body: {
    heardThrough: string | null;
    sentThrough?: string | null;
    spans: SpanFacts[];
  }
) {
  // One writer per source: a raw-page source's are the server's own (page-processing.ts).
  const [page] = db.all<{ source: number }>(
    sql`select ${hasRawPages(sql`${sourceId}`)} as source`
  );
  const phone = page?.source === undefined || page.source === 0;
  const heard =
    phone && body.heardThrough !== null && body.heardThrough !== ""
      ? new Date(body.heardThrough)
      : null;
  const sent =
    phone &&
    body.sentThrough !== undefined &&
    body.sentThrough !== null &&
    body.sentThrough !== ""
      ? new Date(body.sentThrough)
      : null;
  const done = db.transaction((tx) => {
    const [source] = tx
      .insert(sources)
      .values({
        heardThrough: heard,
        id: sourceId,
        sentThrough: sent,
      })
      .onConflictDoUpdate({
        set: {
          heardThrough: sql`max(coalesce(${sources.heardThrough}, excluded.heard_through),
                  coalesce(excluded.heard_through, ${sources.heardThrough}))`,
          // The phone's latest word; a phone that doesn't say keeps the last one.
          sentThrough: sql`coalesce(excluded.sent_through, ${sources.sentThrough})`,
        },
        target: sources.id,
      })
      .returning({ heardThrough: sources.heardThrough })
      .all();
    return {
      heardThrough: source?.heardThrough ?? null,
      moved: saveSpans(tx, sourceId, body.spans),
      stored: body.spans.length,
    };
  });
  return { ...done, sent };
}
