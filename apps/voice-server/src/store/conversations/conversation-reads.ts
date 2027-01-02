import type { Db } from "@voice/db";
import type { JobMap } from "@voice/db/schema";
import {
  conversations,
  holdsTurn,
  settled,
  touchesJob,
  unfinishedJobStates,
  waitsForCredits,
} from "@voice/db/schema";
import type { SQL } from "drizzle-orm";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";

import { dictationContains } from "../audio/quiet-ranges";
import { among } from "../housekeeping/runs";

const JobMapSchema: z.ZodType<JobMap> = z.object({
  segments: z.array(z.tuple([z.number(), z.number()])),
  separatorMs: z.number(),
  starts: z.array(z.number()).optional(),
});

// The jobs whose turns a conversation holds, by their first turn there, with their maps.
export const readJobsIn = (db: Db, conversationId: string) =>
  db
    .all<{ jobId: string; map: string }>(sql`
      select j.id as "jobId", j.map from conversations c
      cross join turns t on ${holdsTurn()}
      join transcription_jobs j on j.id = t.job_id
      where c.id = ${conversationId}
      group by j.id order by min(t.start_at)`)
    .map((j) => ({
      jobId: j.jobId,
      map: JobMapSchema.parse(JSON.parse(j.map)),
    }));

export const readConversation = (db: Db, id: string) =>
  db.query.conversations.findFirst({ where: eq(conversations.id, id) }).sync();

export function conversationFactsSql(
  stalledBefore: number,
  ids: string[],
  due: SQL,
  // What waits outside the archive (holding.ts `waitingSpans`), unfinished like an open fragment.
  waiting: { end: number; sourceId: string; start: number }[] = []
) {
  const isHeld =
    waiting.length > 0
      ? sql` or exists (select 1 from json_each(${JSON.stringify(waiting)}) h
          where h.value ->> 'sourceId' = c.source_id and h.value ->> 'start' < c.capture_ended_at
            and h.value ->> 'end' > c.capture_started_at)`
      : sql``;
  // The unary + keeps SQLite off the source's index: by source it walked every later job of the source, each row
  // read from disk, for each conversation; by state it reads the few jobs waiting or failed.
  const jobIn = (...states: string[]) =>
    sql`exists (select 1 from transcription_jobs j where +j.source_id = c.source_id
        and ${touchesJob()} and j.state in (${sql.join(
          states.map((state) => sql`${state}`),
          sql`, `
        )}))`;

  return sql`
      select c.id, c.state, c.waiting_reason as reason, c.kind = 'imported' as imported,
        not ${settled()} as open,
        coalesce(s.heard_through < ${stalledBefore}
          and s.heard_through < c.capture_ended_at, 1) as stalled,
        ${jobIn(...unfinishedJobStates)}
          or exists (select 1 from speech_fragments f where f.source_id = c.source_id
            and f.object_key is not null and ${touchesJob("c", "f")})${isHeld} as busy,
        ${jobIn("submitted")} as sent, ${jobIn("failed")} as failed,
        exists (select 1 from transcription_jobs j where +j.source_id = c.source_id
          and ${touchesJob()} and ${waitsForCredits("j")}) as for_credits,
        exists (select 1 from turns t where ${holdsTurn()}) as words,
        exists (select 1 from intelligence_runs r
          where r.conversation_id = c.id and r.state = 'valid') as summarized,
        ${due} as due
      from conversations c
      left join sources s on s.id = c.source_id
      where c.retired_at is null ${among(ids)}`;
}

// `cross join` reads a conversation's own turns first, by time: SQLite began with every job of the source.
export const classifyConversationsSql = (
  sourceId: string,
  window: SQL,
  closeBy: number | null,
  at: number
) => sql`
    with live as (
      select c.* from conversations c
      where c.source_id = ${sourceId} and c.retired_at is null and c.kind <> 'imported'
        and (c.closed_at is null or ${window})),
    next as (
      select l.id,
        ${closeBy} is not null and l.capture_ended_at <= ${closeBy} as closed,
        case
          when ${dictationContains(sourceId, sql`l.capture_started_at`, sql`l.capture_ended_at`)}
            then 'dictation'
          when exists (select 1 from transcription_jobs j where j.source_id = ${sourceId}
              and ${touchesJob("l")})
            and not exists (select 1 from transcription_jobs j where j.source_id = ${sourceId}
              and ${touchesJob("l")} and j.state <> 'completed')
            and not exists (select 1 from turns t cross join transcription_jobs j on j.id = t.job_id
              where j.source_id = ${sourceId} and ${holdsTurn("l")})
            then 'silent'
          else 'conversation'
        end as kind
      from live l)
    update conversations as c
    set kind = n.kind,
      closed_at = case when n.closed then coalesce(c.closed_at, ${at}) end
    from next n
    where c.id = n.id and (c.kind <> n.kind or (c.closed_at is not null) <> n.closed)
    returning id`;
