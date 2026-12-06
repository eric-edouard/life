import { openAssignments, readCursor } from "../../host/desk-read";
import { MATTER_HANDED_BACK } from "../../host/events";
import {
  readIsOwnerHolding,
  readMatterNow,
  readOpenMatterHolders,
} from "../../memory/matters/matter-folds";
import {
  MATTER_INDEX,
  readOpenMattersIndexed,
} from "../../memory/matters/matter-index";
import {
  deletionsNow,
  MATTER_LOG,
  MATTER_VERSIONS,
} from "../../memory/memory-files";
import { type Desk, saveCursor } from "../store/desk-store";
import { queue } from "./event-queue";

// His hand-back wakes the matter's agent at once (plan step 6, #2065, #2443): only his hand-back returns a matter he
// held, and the agent goes on from his state. Combines log (`control === "owner"`) and legacy (`ownerHoldsSince`)
// holders so both stores stay consistent until the legacy store goes, once every reader reads the log (#2443); facts only.

const CURSOR = "held_matters";

/** Each open matter by id with since when he holds it (null: Life holds it), combining log and legacy stores. */
export function readOpenMatterHoldersNow(
  legacyFile = MATTER_VERSIONS,
  logFile = MATTER_LOG,
  indexFile = MATTER_INDEX
): Map<string, string | null> {
  const holders = readOpenMatterHolders(legacyFile);
  for (const m of readOpenMattersIndexed(deletionsNow(), logFile, indexFile)) {
    if (m.lifecycle === "open") {
      holders.set(m.id, m.control === "owner" ? m.lastEventAt : null);
    } else {
      holders.delete(m.id);
    }
  }
  return holders;
}

/** Whether he currently holds a matter (`control === "owner"` in log, or `ownerHoldsSince` in legacy store). */
export function readIsOwnerHoldingNow(
  legacyFile = MATTER_VERSIONS,
  logFile = MATTER_LOG,
  indexFile = MATTER_INDEX
) {
  const legacyHolding = readIsOwnerHolding(legacyFile);
  const logById = new Map(
    readOpenMattersIndexed(deletionsNow(), logFile, indexFile).map((m) => [
      m.id,
      m.control === "owner",
    ])
  );
  return (id: string | null | undefined) => {
    if (!id) {
      return false;
    }
    const logged = logById.get(id);
    return logged === undefined ? legacyHolding(id) : logged;
  };
}

/**
 * Queues `matter.handed_back` (the matter, since when he held it) on the open assignment of each matter he held at the
 * last tick that is still open and Life holds now (one naming a matter folded into it counts; one on no matter id,
 * never). One closed or folded meanwhile wakes nothing; the first tick only records what he holds. A matter handed back
 * and taken again between two ticks wakes nothing: he holds it.
 */
export function pollHandBacks(
  { db }: Desk,
  holders: ReadonlyMap<string, string | null> = readOpenMatterHoldersNow(),
  matterNow: (id: string) => string = readMatterNow()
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
