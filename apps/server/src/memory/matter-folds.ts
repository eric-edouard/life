import { readAppended } from "../core/files";
import { AttentionMatter } from "../records/attention";
import { ATTENTION_MATTERS } from "./memory-files";

// Where a folded matter went (`foldedInto`, `memory/matter-endings.ts`): what was keyed to its id before the fold (a
// card's `matter`, an instruction's `matter:` scope) holds on the matter it went into. A later revision of its own undoes it.

/** Each matter whose last revision folds it, and the matter it was folded into. */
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

/** The matter `id` is now: the one it was folded into, through every later fold; itself when never folded. */
export function matterNowOf(id: string, file = ATTENTION_MATTERS) {
  const folds = readFoldedInto(file);
  let now = id;
  for (const seen = new Set([id]); folds.has(now); ) {
    now = folds.get(now) as string;
    if (seen.has(now)) {
      break;
    }
    seen.add(now);
  }
  return now;
}
