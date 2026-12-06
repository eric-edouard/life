import type { Deletions } from "../deletions";
import { deletionsNow, MATTER_LOG } from "../memory-files";
import { projectMatterLog } from "./matter-events";
import { MATTER_INDEX, readOpenMattersIndexed } from "./matter-index";

// Where a merged matter went (`mergedInto`, the log's `merged_into`): what was keyed to its id before (a card's `matter`,
// an instruction's `matter:` scope) holds on the matter it went into. And who holds each open matter, read from the
// open-matter index.

/**
 * Where each matter is now, read once: the one it was merged into (through every later merge); itself otherwise. An
 * absent matter (a card on none) stays absent.
 */
// ponytail: folds the whole log per call, as `readMattersNow`; keep merges in the open-matter index if it ever costs.
export function readMatterNow(
  d: Deletions = deletionsNow(),
  file = MATTER_LOG
) {
  const folds = new Map(
    projectMatterLog(d, undefined, file).matters.flatMap((m) =>
      m.mergedInto ? [[m.id, m.mergedInto] as const] : []
    )
  );
  return <T extends string | undefined>(id: T): T => {
    let now = id;
    for (const seen = new Set([id]); now !== undefined && folds.has(now); ) {
      now = folds.get(now) as T;
      if (seen.has(now)) {
        break;
      }
      seen.add(now);
    }
    return now;
  };
}

/** Each open matter by its id, with since when he holds it (`control` his: its last event; null: Life holds it), read once. */
export const readOpenMatterHolders = (
  file = MATTER_LOG,
  indexFile = MATTER_INDEX
) =>
  new Map(
    readOpenMattersIndexed(deletionsNow(), file, indexFile)
      .filter((m) => m.lifecycle === "open")
      .map((m) => [m.id, m.control === "owner" ? m.lastEventAt : null])
  );

/**
 * Whether he holds a matter now (`control` his), read once: a merged id answers for the matter it went into
 * (`readMatterNow`), so an assignment still naming it keeps his hold.
 */
export function readIsOwnerHolding(
  file = MATTER_LOG,
  indexFile = MATTER_INDEX
) {
  const holders = readOpenMatterHolders(file, indexFile);
  const matterNow = readMatterNow(deletionsNow(), file);
  return (id: string | null | undefined) =>
    Boolean(id && holders.get(matterNow(id)));
}
