import type { MatterNow } from "../../records/matter-event";
import type { Deletions } from "../deletions";
import { deletionsNow, MATTER_LOG } from "../memory-files";
import { isOpenMatter } from "./matter-events";
import {
  MATTER_INDEX,
  readMergedInto,
  readOpenMattersIndexed,
} from "./matter-index";

// Where a merged matter went (`mergedInto`, the log's `merged_into`): what was keyed to its id before (a card's `matter`,
// an instruction's `matter:` scope) holds on the matter it went into. And who holds each open matter, read from the
// matter index.

/**
 * Where each matter is now, read once: the one it was merged into (through every later merge); itself otherwise. An
 * absent matter (a card on none) stays absent. Kept only for parallel PR 3b's `desk/` callers; deleted when 3b lands.
 */
export const readMatterNow = (
  d: Deletions = deletionsNow(),
  file = MATTER_LOG,
  indexFile = MATTER_INDEX
) => readMergedInto(d, file, indexFile);

/** Each open matter by its id, with since when he holds it (`control` his: its last event; null: Life holds it), read once. */
export const readOpenMatterHolders = (
  file = MATTER_LOG,
  indexFile = MATTER_INDEX
) =>
  new Map(
    readOpenMattersIndexed(deletionsNow(), file, indexFile)
      .filter(isOpenMatter)
      .map((m) => [m.id, m.control === "owner" ? m.lastEventAt : null])
  );

/**
 * Whether he holds a matter (`control` his) among the indexed `open` matters: a merged id answers for the matter it went
 * into (`matterNow`), so an assignment still naming it keeps his hold. Pure.
 */
export const isOwnerHoldingOf = (
  open: readonly MatterNow[],
  matterNow: (id: string) => string
) => {
  const held = new Set(
    open.flatMap((m) =>
      isOpenMatter(m) && m.control === "owner" ? [m.id] : []
    )
  );
  return (id: string | null | undefined) =>
    Boolean(id && held.has(matterNow(id)));
};

/** Whether he holds a matter now (`isOwnerHoldingOf`), read once. */
export function readIsOwnerHolding(
  file = MATTER_LOG,
  indexFile = MATTER_INDEX
) {
  const d = deletionsNow();
  return isOwnerHoldingOf(
    readOpenMattersIndexed(d, file, indexFile),
    readMergedInto(d, file, indexFile)
  );
}
