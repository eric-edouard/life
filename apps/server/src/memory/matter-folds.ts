import { readAppended } from "../core/files";
import { AttentionMatter } from "../records/attention";
import { isOpen } from "./attention-state";
import { readAttentionMatters } from "./attention-store";
import type { Deletions } from "./deletions";
import { ATTENTION_MATTERS, deletionsNow } from "./memory-files";

// Where a folded matter went (`foldedInto`, written by the retired group by ending): what was keyed to its id before the fold (a
// card's `matter`, an instruction's `matter:` scope) holds on the matter it went into. A later version of its own, or a deletion taking the holder back before the fold, undoes it: the same rule as `readAttentionMatters`, which decides it.

/** Each matter whose last version folds it, and the matter it was folded into. */
const readFoldedInto = (file = ATTENTION_MATTERS) =>
  readAppended(
    file,
    AttentionMatter,
    (last?: Map<string, string>) => new Map(last),
    (folds, m) => {
      if (m.foldedInto) {
        folds.set(m.id, m.foldedInto);
      } else {
        folds.delete(m.id);
      }
    }
  );

/**
 * Where each matter is now, read once: the one it was folded into (through every later fold), only while
 * `readAttentionMatters` hides it as held; itself otherwise. An absent matter (a card on none) stays absent.
 */
export function readMatterNow(
  d: Deletions = deletionsNow(),
  file = ATTENTION_MATTERS
) {
  const live = new Set(
    readAttentionMatters(d, undefined, file).map((m) => m.id)
  );
  const folds = new Map(
    [...readFoldedInto(file)].filter(([id]) => !live.has(id))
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

/**
 * Whether he holds a matter now (`ownerHoldsSince`), read once: a folded id answers for the matter it went into
 * (`readMatterNow`), so an assignment still naming it keeps his hold.
 */
export function readIsOwnerHolding(file = ATTENTION_MATTERS) {
  const d = deletionsNow();
  const held = new Set(
    readAttentionMatters(d, undefined, file)
      .filter((m) => m.ownerHoldsSince)
      .map((m) => m.id)
  );
  const matterNow = readMatterNow(d, file);
  return (id: string | null | undefined) =>
    Boolean(id && held.has(matterNow(id)));
}

/** Each open matter by its id, with since when he holds it (`ownerHoldsSince`; null: Life holds it), read once. */
export const readOpenMatterHolders = (file = ATTENTION_MATTERS) =>
  new Map(
    readAttentionMatters(deletionsNow(), undefined, file)
      .filter(isOpen)
      .map((m) => [m.id, m.ownerHoldsSince ?? null])
  );
