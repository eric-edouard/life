import {
  openAssignments,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { MATTER_HANDED_BACK } from "../../events/events";
import { readOpenMatterHolders } from "../../memory/matters/matter-folds";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import type { AgentService } from "../store/agent-service-writes";
import { queue, saveCursor } from "../store/agent-service-writes";

// His hand-back wakes the matter's agent at once (plan step 6, #2065, #2443): only his hand-back returns a matter he
// held, and the agent goes on from his state (`control`, the matter log's); facts only.

const CURSOR = "held_matters";

/**
 * Queues `matter.handed_back` (the matter, since when he held it) on the open assignment of each matter he held at the
 * last tick that is still open and Life holds now (one naming a matter folded into it counts; one on no matter id,
 * never). One closed or folded meanwhile wakes nothing; the first tick only records what he holds. A matter handed back
 * and taken again between two ticks wakes nothing: he holds it.
 */
export function pollHandBacks(
  { db }: AgentService,
  holders: ReadonlyMap<string, string | null> = readOpenMatterHolders(),
  matterNow: (id: string) => string = readMergedInto()
) {
  const last = readCursor(db, CURSOR);
  const was: Record<string, string> = last ? JSON.parse(last) : {};
  const onMatter = (matter: string) =>
    openAssignments(db).find(
      (s) => s.matter_id && matterNow(s.matter_id) === matter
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
        Object.fromEntries([...holders].filter(([, since]) => since))
      )
    );
  })();
}
