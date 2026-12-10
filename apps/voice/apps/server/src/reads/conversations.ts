import type { Db } from "@voice/db";
import { conversations, type JobMap } from "@voice/db/schema";
import { eq, sql } from "drizzle-orm";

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
