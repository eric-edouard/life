import { Database } from "bun:sqlite";
import { join } from "node:path";

import { EMBEDDED_T3_BASE } from "../../../core/paths";

// With patch 0019 ProjectionMaintenance writes this title last. Both RPC projection paths hide
// deleted rows immediately, even while the outbox still holds the purge.
export function isT3ThreadPurged(
  threadId: string,
  accepted: boolean,
  base = EMBEDDED_T3_BASE
): boolean {
  try {
    const db = new Database(join(base, "userdata", "statev2.sqlite"), {
      readonly: true,
    });
    try {
      db.run("PRAGMA busy_timeout=100");
      const row = db
        .query<{ done: number }, [string, number]>(`select
 not exists(select 1 from orchestration_v2_projection_messages where thread_id=?1)
 and not exists(select 1 from orchestration_v2_projection_provider_sessions
   where thread_id=?1 and json_extract(payload_json,'$.lastError') is not null)
 and coalesce((select case when deleted_at is not null and title='Deleted thread' then 1 else 0 end
 from orchestration_v2_projection_threads where thread_id=?1),?2) as done`)
        .get(threadId, Number(accepted));
      return row?.done === 1;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}
