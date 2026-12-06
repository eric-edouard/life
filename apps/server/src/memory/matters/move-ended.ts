import { HOUR } from "../../core/clock";
import type { Correction } from "../../records/observation";

// His Undo of his Mark as done or Drop on a your move card: the one rule for whether it may still be taken back, read by
// `read_thread` (its settled card), `read_matter` (a step's `undo`) and the writer (host's `undoMoveEnd`). Pure.

export type MoveEnded = Extract<Correction, { kind: "move-ended" }>;

/** Whether the matter store can still go back to before his tap's version `rev` of `matter` (`matterBeforeTapOf`). */
export type IsStoreBack = (matter: string, rev: number) => boolean;

/**
 * His latest Mark as done or Drop on your move card `ref` (`move-ended`) while his Undo may still take it back: none once
 * a later word of his on one of its steps settled it again (a Reopen: his Undo, or his Reopen of the matter; an
 * `outdated`: lifting it would undo that word too), or once the matter store moved past his tap's version
 * (`isStoreBack`), or once a deletion reached its card, its matter or a step (`gone`). Its to-do items are checked by the writer, on his list as the ledger reads it.
 */
export function moveEndToUndoOf(
  corrections: readonly Correction[],
  ref: string,
  isStoreBack: IsStoreBack,
  gone: ReadonlySet<string>
): MoveEnded | undefined {
  const i = corrections.findLastIndex(
    (c) => c.kind === "move-ended" && c.ref === ref
  );
  const end = corrections[i];
  if (end?.kind !== "move-ended") {
    return undefined;
  }
  const steps = new Set(end.steps);
  const isSettledSince = corrections
    .slice(i + 1)
    .some(
      (c) =>
        (c.kind === "matter-reopened" && c.steps.some((s) => steps.has(s))) ||
        (c.kind === "outdated" && c.observations.some((o) => steps.has(o)))
    );
  return isSettledSince ||
    [end.ref, end.matter, ...end.steps].some((r) => gone.has(r)) ||
    (end.matterRev !== undefined && !isStoreBack(end.matter, end.matterRev))
    ? undefined
    : end;
}

/** How long his ended your move card stays on his opening screen, settled, with its Undo: about one sitting. */
export const MOVE_UNDO_SHOWN_MS = HOUR;

/**
 * His your move cards he ended within `MOVE_UNDO_SHOWN_MS` of `now` that his Undo may still take back
 * (`moveEndToUndoOf`), oldest first: the settled rows
 * his opening screen keeps.
 */
export const shownMoveEndsOf = (
  corrections: readonly Correction[],
  now: Date,
  isStoreBack: IsStoreBack,
  gone: ReadonlySet<string>
) =>
  corrections.filter(
    (c): c is MoveEnded =>
      c.kind === "move-ended" &&
      now.getTime() - Date.parse(c.at) < MOVE_UNDO_SHOWN_MS &&
      moveEndToUndoOf(corrections, c.ref, isStoreBack, gone) === c
  );
