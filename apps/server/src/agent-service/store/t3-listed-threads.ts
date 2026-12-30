import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { clock } from "../../core/clock";

interface ListedThread {
  /** T3 holds no group and he never took it out of one (T3 then keeps `null`). */
  isNeverGrouped: number;
  /** He neither pinned, snoozed nor reopened it, nor turned its auto-settle off. */
  isLeftToLife: number;
  id: string;
  updatedAt: string;
}

/** T3's threads still listed as active, read from its own store; none before it has one. */
export function readListedThreads(base: string): ListedThread[] {
  const file = join(base, "userdata", "statev2.sqlite");
  if (!existsSync(file)) {
    return [];
  }
  const db = new Database(file, { readonly: true });
  try {
    db.run("PRAGMA busy_timeout=100");
    return db
      .query<ListedThread, [string]>(
        `select thread_id as id, updated_at as updatedAt,
           json_type(payload_json, '$.group') is null as isNeverGrouped,
           (json_extract(payload_json, '$.settledOverride') is null
             and json_extract(payload_json, '$.pinnedAt') is null
             and coalesce(json_extract(payload_json, '$.snoozedUntil') <= ?, 1)
             and json_extract(payload_json, '$.autoSettleDisabledAt') is null) as isLeftToLife
         from orchestration_v2_projection_threads
         where deleted_at is null and archived_at is null
           and json_extract(payload_json, '$.settledOverride') is not 'settled'`
      )
      .all(clock().toISOString());
  } finally {
    db.close();
  }
}
