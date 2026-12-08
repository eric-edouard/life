import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openReadOnly } from "../core/sqlite";
import { hasTable } from "../desk-store/desk-shape";
import type { Deletions } from "../memory/deletions";
import type { CarryOutcome } from "../memory/matters/matter-carry";
import { watchOfWait } from "../memory/matters/matter-carry";
import {
  isEventDeleted,
  projectMatterLog,
  readMatterLog,
  uncarriedOpenMattersOf,
} from "../memory/matters/matter-events";
import { matterNowOfLegacy } from "../memory/matters/matter-legacy";
import { isDerivedRefOf } from "../memory/refs";
import type { MatterWatch } from "../records/matter-event";
import type { Matter } from "../records/matter-version";
import { WaitFilter } from "../records/registered-agent";

// What the matters' move into the log (#2443, E1, `migrateMatterLog`) reads of the desk, and what it reports: counts
// only, never a matter's words. Deleted with the step once it ran on his install.

/** The desk's open work by matter id, read only (`carryLegacyMatters`): none without its store. */
export function readDeskWork(state: string) {
  const path = join(state, "desk", "desk.sqlite");
  const work = {
    leases: new Set<string>(),
    open: new Set<string>(),
    waits: new Map<string, MatterWatch>(),
  };
  if (!existsSync(path)) {
    return work;
  }
  // A store closed cleanly has no WAL: all of it is in its file, read as is (a read-only open can't make its `-shm`).
  const db = existsSync(`${path}-wal`)
    ? openReadOnly(path)
    : new Database(`file:${path}?immutable=1`, { readonly: true });
  try {
    if (hasTable(db, "matter_work")) {
      for (const { matter_id } of db
        .query<{ matter_id: string }, []>(
          "select matter_id from matter_work where lease in ('idle', 'running')"
        )
        .all()) {
        work.leases.add(matter_id);
      }
    }
    const open = db
      .query<
        {
          matter_id: string;
          wait_events: string;
          wait_is_default: number;
          wait_reason: string | null;
          wait_until: string | null;
        },
        []
      >(
        "select matter_id, wait_events, wait_until, wait_reason, wait_is_default from assignment where closed_at is null and matter_id is not null"
      )
      .all();
    for (const a of open) {
      work.open.add(a.matter_id);
      const events = WaitFilter.array().safeParse(JSON.parse(a.wait_events));
      const watch =
        !a.wait_is_default &&
        a.wait_reason &&
        events.success &&
        watchOfWait({
          events: events.data,
          reason: a.wait_reason,
          until: a.wait_until,
        });
      if (watch) {
        work.waits.set(a.matter_id, watch);
      }
    }
  } finally {
    db.close();
  }
  return work;
}

/** What the matters' move into the log did, in counts only (never a matter's words). */
export interface MatterLogMove {
  /** Of the matters moved: open with no watch, step he owes or live lease, and closed on Life's readings alone. Both 0. */
  broken: { derivedOnlyClosures: number; uncarried: number };
  history: Record<string, number>;
  legacy: { closed: number; closing: number; open: number; total: number };
  moved: { closed: number; closing: number; open: number; total: number };
}

const countsOf = (lifecycles: readonly string[]) => ({
  closed: lifecycles.filter((l) => l === "closed").length,
  closing: lifecycles.filter((l) => l === "closing").length,
  open: lifecycles.filter((l) => l === "open").length,
  total: lifecycles.length,
});

/** What the move did, as counts (`MatterLogMove`), from its matters, each one's carry outcome and the log after it. */
export function matterLogMoveOf(
  matters: readonly Matter[],
  outcomes: ReadonlyMap<string, CarryOutcome>,
  leases: ReadonlySet<string>,
  file: string,
  d: Deletions
): MatterLogMove {
  const carried = new Set(
    readMatterLog(file)
      .filter((e) => e.kind === "legacy" && !isEventDeleted(e, d))
      .map((e) => e.matterId)
  );
  const legacyIds = new Set(matters.map((m) => m.id));
  const moved = projectMatterLog(d, undefined, file).matters.filter(
    (m) => legacyIds.has(m.id) && carried.has(m.id)
  );
  const history: Record<string, number> = {};
  for (const outcome of outcomes.values()) {
    if (outcome !== "written" && outcome !== "unchanged") {
      history[outcome] = (history[outcome] ?? 0) + 1;
    }
  }
  return {
    broken: {
      derivedOnlyClosures: moved.filter(
        (m) =>
          m.closed &&
          m.closed.proof !== "owner" &&
          m.closed.refs.every((r) => isDerivedRefOf(r.ref))
      ).length,
      uncarried: uncarriedOpenMattersOf(moved, (id) => leases.has(id)).length,
    },
    history,
    legacy: countsOf(matters.map((m) => matterNowOfLegacy(m).lifecycle)),
    moved: countsOf(moved.map((m) => m.lifecycle)),
  };
}
