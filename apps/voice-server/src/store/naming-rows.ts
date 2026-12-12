import type { Db } from "@voice/db";
import { conversations, live } from "@voice/db/schema";
import type { SQL } from "drizzle-orm";
import { and, sql } from "drizzle-orm";
import { latestSeqOf, touchedSinceSql, VOICE_CHANGE_KINDS } from "./change-log";

const PAGE = 128;

export function* liveNamingConversations(
  db: Db,
  limit = PAGE
): Generator<{ id: string; started: Date }> {
  let after: { id: string; started: Date } | undefined;
  while (true) {
    const rows = db
      .select({ id: conversations.id, started: conversations.captureStartedAt })
      .from(conversations)
      .where(
        and(
          live,
          after
            ? sql`(${conversations.captureStartedAt}, ${conversations.id}) > (${after.started.getTime()}, ${after.id})`
            : undefined
        )
      )
      .orderBy(conversations.captureStartedAt, conversations.id)
      .limit(limit)
      .all();
    yield* rows;
    if (rows.length < limit) {
      return;
    }
    after = rows.at(-1);
  }
}

export const readNamingSnapshot = <T>(
  db: Db,
  build: () => T
): { seen: number; value: T } =>
  db.transaction(() => {
    const seen = latestSeqOf(db, VOICE_CHANGE_KINDS);
    return {
      seen,
      value: build(),
    };
  });

// Direct changes include retired conversations. Evidence changes can also touch jobs across a conversation boundary.
export const namingChangesSql = (
  since: number,
  through: number,
  hasEvidenceChange: boolean
): SQL => sql`
  with changed(id) as (
    select distinct ref from change_log where seq > ${since} and seq <= ${through} and +kind = 'conversation'
    ${hasEvidenceChange ? sql`union select id from (${touchedSinceSql(since, through)})` : sql``}
  )
  select changed.id, c.capture_started_at as started
  from changed left join conversations c on c.id = changed.id and c.retired_at is null limit ${PAGE + 1}`;

export const readNamingChanges = (
  db: Db,
  since: number,
  through: number,
  hasEvidenceChange: boolean
): { id: string; started: number | null }[] | undefined => {
  const rows = db.all<{ id: string; started: number | null }>(
    namingChangesSql(since, through, hasEvidenceChange)
  );
  // Overflow asks the worker to rebuild in bounded pages. Never publish a truncated change set.
  return rows.length > PAGE ? undefined : rows;
};
