import type { Database } from "bun:sqlite";

import { readMergedInto } from "../memory/matters/matter-index-reads";
import type { AssignmentRow } from "./agent-service-read";

// Subject-based active execution lookup for a matter (resolving folded aliases through `matterNow`, no `matter_work` table).

/**
 * The active open execution assignment currently running or queued on `matterId`, or undefined when none is allocated.
 */
export function activeAssignmentOfMatter(
  db: Database,
  matterId: string,
  matterNow: (id: string) => string = readMergedInto()
): AssignmentRow | undefined {
  return canonicalAssignmentOf(db, matterNow(matterId), matterNow);
}

/** The stopped agent holding an open paused assignment on `canonical`, if any. */
export const stoppedCarrierOf = (
  db: Database,
  canonical: string,
  matterNow: (id: string) => string = readMergedInto()
): string | undefined =>
  db
    .query<{ agent_id: string; matter_id: string }, []>(
      `select s.agent_id, s.matter_id from assignment s join agent a on a.id = s.agent_id
       where s.closed_at is null and a.status = 'stopped' and s.matter_id is not null`
    )
    .all()
    .find((s) => matterNow(s.matter_id) === canonical)?.agent_id;

/** Whether a stopped agent currently holds an open paused assignment on `canonical`. */
export const isMatterPausedOnStoppedAgent = (
  db: Database,
  canonical: string,
  matterNow: (id: string) => string = readMergedInto()
): boolean => stoppedCarrierOf(db, canonical, matterNow) !== undefined;

/** The carrying assignment: owner-started before agent service, direct before alias, then oldest; active agents only. */
export function canonicalAssignmentOf(
  db: Database,
  canonical: string,
  matterNow: (id: string) => string
): AssignmentRow | undefined {
  return db
    .query<AssignmentRow, [string]>(
      `select s.* from assignment s join agent a on a.id = s.agent_id
     where s.closed_at is null and a.status = 'active' and s.matter_id is not null
     order by (s.opened_by = 'owner') desc, (s.matter_id = ?1) desc, s.opened_at, s.rowid`
    )
    .all(canonical)
    .find((s) => s.matter_id !== null && matterNow(s.matter_id) === canonical);
}

/** Most recent agent that held an assignment on canonical `matterId` (open or closed), for worker continuity. */
export const lastWorkerOfMatter = (
  db: Database,
  matterId: string
): string | undefined =>
  db
    .query<{ agentId: string }, [string]>(
      "select agent_id as agentId from assignment where matter_id = ? order by opened_at desc, rowid desc limit 1"
    )
    .get(matterId)?.agentId;
