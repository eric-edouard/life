// Chapters: what summary runs of prompt version 11 and before wrote (runs.ts). No run writes them now, but old
// conversations keep showing theirs (owner, 10 Dec 2026), so every read of the `chapters` table is here, and
// nowhere else (scripts/gates/retiring.json).

import type { Db } from "@voice/db";
import { chapters } from "@voice/db/schema";
import { gt, inArray, or, sql } from "drizzle-orm";

// Chapters by id, and every chapter of these conversations, their summaries as `rendererFor` renders each
// conversation's now (the feed).
export function loadChapters(
  db: Db,
  ids: string[],
  conversationIds: string[],
  rendererFor: (conversationId: string) => (summary: string) => string
) {
  if (ids.length === 0 && conversationIds.length === 0) {
    return [];
  }
  const rows = db
    .select()
    .from(chapters)
    .where(
      or(
        inArray(chapters.id, ids),
        inArray(chapters.conversationId, conversationIds)
      )
    )
    .all();
  const renderers = new Map(
    [...new Set(rows.map((c) => c.conversationId))].map(
      (id) => [id, rendererFor(id)] as const
    )
  );
  return rows.map((c) => ({
    conversationId: c.conversationId,
    endAt: c.endAt.toISOString(),
    id: c.id,
    startAt: c.startAt.toISOString(),
    summary:
      c.summary && (renderers.get(c.conversationId)?.(c.summary) ?? c.summary),
    title: c.title,
  }));
}

// When each chapter summarized since `since` ended, and when it was first summarized (latency.ts `oldChapterLatency`).
export const chapterSummaryTimes = (db: Db, since: Date) =>
  db
    .select({ endAt: chapters.endAt, summarizedAt: chapters.summarizedAt })
    .from(chapters)
    .where(gt(chapters.summarizedAt, since))
    .all();

// In SQL, for a conversation `c`: a JSON array of its chapters' ids (turns.ts logs them with the conversation).
export const chapterIdsOf = () =>
  sql.raw(
    "(select json_group_array(h.id) from chapters h where h.conversation_id = c.id)"
  );

// In SQL, for a conversation `c` and the change log rows `log` (change-log.ts `touchedSince`): one of its chapters
// changed.
export const chapterTouched = () =>
  sql.raw(`c.id in (select h.conversation_id from chapters h
        join log on log.kind = 'chapter' and log.ref = h.id)`);
