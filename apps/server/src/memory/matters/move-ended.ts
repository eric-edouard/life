import { HOUR } from "../../core/clock";
import type { Correction } from "../../records/observation";
import { reopenedAtOf } from "../retirements";

// His Undo of his Mark as done or Drop on a your move card: the one rule for whether it may still be taken back, read by
// `read_matter` (a step's `undo`) and by the writer (host's `undoMoveEnd`). Pure.

export type MoveEnded = Extract<Correction, { kind: "move-ended" }>;

/**
 * His latest Mark as done or Drop on your move card `ref` (`move-ended`) while his Undo may still take it back: none once a
 * later Reopen pins one of its steps (his Undo, or his Reopen of the matter), or once the matter store holds a version
 * newer than the one his tap wrote (`liveRev`, its live version's): putting back the one before would undo that too.
 */
export function moveEndToUndoOf(
  corrections: readonly Correction[],
  ref: string,
  liveRev: number | undefined
): MoveEnded | undefined {
  const end = corrections.findLast(
    (c): c is MoveEnded => c.kind === "move-ended" && c.ref === ref
  );
  if (!end) {
    return undefined;
  }
  const reopened = reopenedAtOf(corrections);
  const isReopened = end.steps.some(
    (s) => Date.parse(reopened.get(s) ?? "") >= Date.parse(end.at)
  );
  return isReopened ||
    (end.matterRev !== undefined && liveRev !== end.matterRev)
    ? undefined
    : end;
}

/** How long his ended your move card stays on his opening screen, settled, with its Undo: about one sitting. */
export const MOVE_UNDO_SHOWN_MS = HOUR;

/**
 * His your move cards he ended within `MOVE_UNDO_SHOWN_MS` of `now` that his Undo may still take back (`moveEndToUndoOf`,
 * `revOf` the matter store's live version of a matter), newest last: the settled rows his opening screen keeps.
 */
export const shownMoveEndsOf = (
  corrections: readonly Correction[],
  now: Date,
  revOf: (matter: string) => number | undefined
) =>
  corrections.filter(
    (c): c is MoveEnded =>
      c.kind === "move-ended" &&
      now.getTime() - Date.parse(c.at) < MOVE_UNDO_SHOWN_MS &&
      moveEndToUndoOf(corrections, c.ref, revOf(c.matter)) === c
  );
