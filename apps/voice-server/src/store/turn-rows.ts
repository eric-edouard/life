import type { Db } from "@voice/db";
import { holdsTurn, transcripts, turns } from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";

import { chapterIdsOf } from "./old-chapters";

export function updateParsedTranscript(
  tx: Pick<Db, "select" | "update" | "delete" | "insert">,
  jobId: string,
  values: Partial<typeof transcripts.$inferInsert>
) {
  return tx
    .update(transcripts)
    .set(values)
    .where(eq(transcripts.jobId, jobId))
    .run();
}

export function deleteJobTurns(
  tx: Pick<Db, "select" | "update" | "delete" | "insert">,
  jobId: string
) {
  return tx
    .delete(turns)
    .where(eq(turns.jobId, jobId))
    .returning({ turnIndex: turns.turnIndex })
    .all();
}

export function insertJobTurns(
  tx: Pick<Db, "select" | "update" | "delete" | "insert">,
  values: (typeof turns.$inferInsert)[]
) {
  return tx.insert(turns).values(values).run();
}

export const landedEarlier = (tx: Pick<Db, "all">, jobId: string) =>
  tx.all<{
    // A JSON array of ids.
    chapters: string;
    end: number;
    id: string;
    start: number;
  }>(sql`
    select c.id, c.capture_started_at as start, c.capture_ended_at as end,
      ${chapterIdsOf()} as chapters
    from (select c.*, (select min(t.start_at) from turns t where t.job_id = ${jobId}
        and ${holdsTurn()}) as first
      from conversations c where c.retired_at is null) c
    where c.first is not null
      and exists (select 1 from turns o where o.job_id <> ${jobId}
        and o.start_at > c.first and o.start_at < c.capture_ended_at)`);
