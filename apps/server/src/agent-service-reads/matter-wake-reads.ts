import type { Database } from "bun:sqlite";
import { readMergedInto } from "../memory/matters/matter-index-reads";
import type { AssignmentRow } from "./agent-service-read";
import { matterWorkOf } from "./move-read";

// Carrying assignment selection for a matter (resolving folded aliases through `matterNow`).

/**
 * The active open assignment holding `matterId`'s live `matter_work` lease (`lease !== "parked"`), or undefined when
 * unleased or parked. Resolves folded matter ids through `matterNow`.
 */
export function leasedAssignmentOf(
  db: Database,
  matterId: string,
  matterNow: (id: string) => string = readMergedInto()
): AssignmentRow | undefined {
  const canonical = matterNow(matterId);
  const carrier = canonicalAssignmentOf(db, canonical, matterNow);
  if (!carrier) {
    return;
  }
  const work = matterWorkOf(db, carrier.matter_id ?? canonical);
  return work?.lease === "parked" ? undefined : carrier;
}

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
