import { z } from "zod";

import {
  openAssignments,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { parseJsonWith } from "../../core/json";
import { ownerWorkSince } from "../../core/settings";
import { MATTER_HANDED_BACK } from "../../events/events";
import { readOpenMatterHolders } from "../../memory/matters/matter-direct";
import { isOpenMatter } from "../../memory/matters/matter-events";
import {
  readMergedInto,
  readOpenMatters,
} from "../../memory/matters/matter-index-reads";
import { queue } from "../store/agent-event-writes";
import type { AgentService } from "../store/agent-service-writes";
import { saveCursor } from "../store/agent-service-writes";

// His hand-back wakes the matter's agent at once (plan step 6, #2065, #2443): only his hand-back returns a matter he
// held, and the agent goes on from his state (`control`, the matter log's); facts only.

const CURSOR = "held_matters";

/** A take and hand-back can both happen between ticks. Use the indexed action,
 * not a change in the polled holder. The queue deduplicates the original id. */
const queueRequestedHandBacks = (
  db: AgentService["db"],
  since: string,
  matterNow: (id: string) => string
): void => {
  const open = openAssignments(db);
  const wakes = readOpenMatters().flatMap((m) => {
    const back = m.handBack;
    if (!(isOpenMatter(m) && back) || Date.parse(back.at) < Date.parse(since)) {
      return [];
    }
    const s = open.find(
      (a) =>
        a.matter_id !== null &&
        a.matter_id !== "" &&
        matterNow(a.matter_id) === m.id
    );
    return s && Date.parse(s.opened_at) <= Date.parse(back.at)
      ? [
          {
            assignment: s.id,
            eventId: back.id,
            payload: {
              at: back.at,
              heldSince: back.heldSince,
              matter: m.id,
              subject: s.matter_id,
            },
          },
        ]
      : [];
  });
  queue(db, MATTER_HANDED_BACK, wakes);
};

/**
 * Queues `matter.handed_back` (the matter, since when he held it) on the open assignment of each matter he held at the
 * last tick that is still open and Life holds now (one naming a matter folded into it counts; one on no matter id,
 * never). One closed or folded meanwhile wakes nothing; the first tick only records what he holds. A matter handed back
 * and taken again between two ticks wakes nothing: he holds it.
 */
export function pollHandBacks(
  { db }: AgentService,
  snapshot?: ReadonlyMap<string, string | null>,
  matterNow: (id: string) => string = readMergedInto()
) {
  const since = ownerWorkSince();
  if (since !== undefined) {
    queueRequestedHandBacks(db, since, matterNow);
    return;
  }
  const holders = snapshot ?? readOpenMatterHolders();
  const last = readCursor(db, CURSOR);
  const was: Record<string, string> =
    typeof last === "string" && last !== ""
      ? parseJsonWith(last, z.record(z.string(), z.string()), CURSOR)
      : {};
  const onMatter = (matter: string) =>
    openAssignments(db).find(
      (s) =>
        s.matter_id !== null &&
        s.matter_id !== "" &&
        matterNow(s.matter_id) === matter
    );
  db.transaction(() => {
    queue(
      db,
      MATTER_HANDED_BACK,
      Object.entries(was).flatMap(([matter, heldSince]) => {
        const s = holders.get(matter) === null ? onMatter(matter) : undefined;
        return s
          ? [
              {
                assignment: s.id,
                eventId: `${matter}.${MATTER_HANDED_BACK}.${heldSince}`,
                payload: { heldSince, matter },
              },
            ]
          : [];
      })
    );
    saveCursor(
      db,
      CURSOR,
      JSON.stringify(
        Object.fromEntries(
          [...holders].filter(
            ([, heldAt]) => typeof heldAt === "string" && heldAt !== ""
          )
        )
      )
    );
  })();
}
