import type { Database } from "bun:sqlite";
import { clock } from "../core/clock";
import { readIsDirect } from "../memory/matters/matter-direct";
import { isOpenMatter } from "../memory/matters/matter-events";
import {
  readMergedInto,
  readOpenMattersIndexed,
} from "../memory/matters/matter-index";
import { deletionsNow } from "../memory/memory-files";
import type { EventFilter, WaitFilter } from "../records/registered-agent";
import {
  type AssignmentRow,
  agentOf,
  filtersOf,
  openAssignmentOfMatter,
  openAssignments,
} from "./desk-read";
import { matterWorkOf } from "./move-read";

// What an assignment hears (#2060, the one wake loop): its wait, plus what its leased matter waits for beyond it. Read
// by the desk's polls and by the reads of what wakes an agent (`host/agents-now.ts`), so both say the same.

/**
 * The active open assignment holding `matterId`'s live `matter_work` lease (`lease !== "parked"`), or undefined when
 * unleased or parked. Resolves folded matter ids through `matterNow`.
 */
export function leasedAssignmentOf(
  db: Database,
  matterId: string,
  matterNow: (id: string) => string = (id) => id
): AssignmentRow | undefined {
  const canonical = matterNow(matterId);
  const work = matterWorkOf(db, canonical) ?? matterWorkOf(db, matterId);
  if (work?.lease === "parked") {
    return;
  }
  return canonicalAssignmentOf(db, canonical, matterNow);
}

/** The carrying assignment: owner-started before desk, direct before alias; undefined when its agent is inactive. */
export function canonicalAssignmentOf(
  db: Database,
  canonical: string,
  matterNow: (id: string) => string
): AssignmentRow | undefined {
  const onMatter = openAssignments(db).filter(
    (s) => s.matter_id && matterNow(s.matter_id) === canonical
  );
  const onTarget = openAssignmentOfMatter(db, canonical);
  const byOwner = onMatter.filter((s) => s.opened_by === "owner");
  const direct =
    (onTarget?.opened_by === "owner"
      ? onTarget
      : byOwner.find((s) => s.matter_id === canonical)) ??
    byOwner[0] ??
    onTarget ??
    onMatter[0];
  if (!direct) {
    return;
  }
  return agentOf(db, direct.agent_id)?.status === "active" ? direct : undefined;
}

/** Each matter assignment's wake filters beyond its wait (`readMatterWakeFilters`), by assignment id. */
export type MatterWakeFilters = ReadonlyMap<string, EventFilter[]>;

/**
 * What each of `assignments` holding its matter's live lease (`leasedAssignmentOf`) hears beyond its wait: the matter's
 * watch triggers, incoming by default (as the watcher reads them, `openWatchesOf`), and, a matter he handles directly
 * (`readIsDirect`), each of its people; none while he holds it. So the watcher's wake on a leased matter is the desk's
 * own (`routeMatterWakes` drops it). Read once a poll.
 */
export function readMatterWakeFilters(
  db: Database,
  assignments: readonly Pick<AssignmentRow, "id" | "matter_id">[]
): MatterWakeFilters {
  if (!assignments.some((s) => s.matter_id)) {
    return new Map();
  }
  const d = deletionsNow();
  const matterNow = readMergedInto(d);
  const leased = assignments.filter(
    (s) =>
      s.matter_id && leasedAssignmentOf(db, s.matter_id, matterNow)?.id === s.id
  );
  if (leased.length === 0) {
    return new Map();
  }
  const matters = new Map(readOpenMattersIndexed(d).map((m) => [m.id, m]));
  const isDirect = readIsDirect(clock());
  return new Map(
    leased.flatMap((s) => {
      const m = s.matter_id ? matters.get(matterNow(s.matter_id)) : undefined;
      if (!(m && isOpenMatter(m)) || m.control === "owner") {
        return [];
      }
      const filters = [
        ...(m.watch?.triggers ?? []),
        ...(isDirect(m.id) ? m.people.map((person) => ({ person })) : []),
      ].map((f) => ({ from_me: false, ...f }));
      return filters.length > 0 ? [[s.id, filters] as const] : [];
    })
  );
}

/**
 * What assignment `s` hears: its wait, plus what its leased matter waits for beyond it (`extra`). Two filters hearing
 * one event wake it once (`routeOf`, `queue`).
 */
export const wakeFiltersOf = (
  s: Pick<AssignmentRow, "id" | "wait_events">,
  extra: MatterWakeFilters = new Map()
): WaitFilter[] => [...filtersOf(s), ...(extra.get(s.id) ?? [])];
