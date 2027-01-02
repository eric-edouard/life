import type { MatterNow } from "../../records/matter-event";
import { deletionsNow } from "../corrections/corrections";
import { MATTER_LOG } from "../store/memory-paths";
import { isOpenMatter } from "./matter-events";
import { readMergedInto, readOpenMatters } from "./matter-index-reads";

// Where a merged matter went (`mergedInto`, the log's `merged_into`): what was keyed to its id before (a card's `matter`,
// an instruction's `matter:` scope) holds on the matter it went into. And who holds each open matter, read from the
// matter index.

/** Each open matter by its id, with since when he holds it (`control` his: its last event; null: Life holds it), read once. */
export const readOpenMatterHolders = (file = MATTER_LOG, indexFile?: string) =>
  new Map(
    readOpenMatters(deletionsNow(), file, indexFile)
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
    Boolean(typeof id === "string" && id !== "" && held.has(matterNow(id)));
};

/** Whether he holds a matter now (`isOwnerHoldingOf`), read once. */
export function readIsOwnerHolding(file = MATTER_LOG, indexFile?: string) {
  const d = deletionsNow();
  return isOwnerHoldingOf(
    readOpenMatters(d, file, indexFile),
    readMergedInto(d, file, indexFile)
  );
}
