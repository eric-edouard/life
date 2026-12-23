import { holdsTurnOfJob } from "@voice/db/schema";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

// Whether a live conversation holds the job `job` names (a column or a bound id): the view's rule for one
// job, seeking the job's own turns by its key and stopping at the first one held. A correlated
// `exists (… conversation_jobs where job_id = …)` builds the whole view instead, reading every turn row
// of the archive from disk (hundreds of MB) on each call. Per turn, the conversations started at or
// before it are read newest first, so the one holding it is usually the first; a turn after every live
// conversation's end (not grouped yet) is ruled out by a bound SQLite computes once and checks first.
export const isJobHeldSql = (job: SQL): SQL => sql`exists (
  select 1 from turns held_t where held_t.job_id = ${job}
    and (select 1 from conversations held_c
      cross join transcription_jobs held_j
      where held_j.id = held_t.job_id and held_c.retired_at is null and ${holdsTurnOfJob("held_c", "held_t", "held_j")}
      order by held_c.capture_started_at desc limit 1) is not null
    and held_t.start_at < (select max(held_e.capture_ended_at) from conversations held_e
      where held_e.retired_at is null))`;
