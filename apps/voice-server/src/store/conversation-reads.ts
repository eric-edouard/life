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

import { dictationContains } from "./quiet-ranges";
import { among } from "./runs";

// The jobs whose turns start inside [from, to), by their first turn there, with their maps.
export const readJobsIn = (db: Db, from: Date, to: Date) =>
  db
    .all<{ jobId: string; map: string }>(sql`
      select j.id as "jobId", j.map from turns t
      join transcription_jobs j on j.id = t.job_id
      where t.start_at >= ${from.getTime()} and t.start_at < ${to.getTime()}
      group by j.id order by min(t.start_at)`)
    .map((j) => ({ jobId: j.jobId, map: JSON.parse(j.map) as JobMap }));

export const readConversation = (db: Db, id: string) =>
  db.query.conversations.findFirst({ where: eq(conversations.id, id) }).sync();

export function conversationFactsSql(
  stalledBefore: number,
  stuck: Date | null,
  ids: string[],
  due: SQL
) {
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
        coalesce(c.capture_ended_at > ${stuck?.getTime() ?? null}, 0) as mac_held,
        ${jobIn(...unfinishedJobStates)}
          or exists (select 1 from speech_fragments f where f.source_id = c.source_id
            and f.object_key is not null and ${touchesJob("c", "f")}) as busy,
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
          when ${dictationContains(sql`l.capture_started_at`, sql`l.capture_ended_at`)}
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
