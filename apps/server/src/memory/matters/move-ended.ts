import { HOUR } from "../../core/clock";
import type { Correction } from "../../records/correction";
import { backendPrefix, canRestoreTodoItems } from "../../todo-list/backend";
import type { LedgerTodoItem } from "../../todo-list/todo-items-from-ledger";
import {
  isTickedOrRemoved,
  todoItemsOf,
} from "../../todo-list/todo-items-from-ledger";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import { reopenedAtOf } from "../corrections/status-folds";
import { readLedger } from "../ledger/read-ledger";
import { MATTER_LOG } from "../store/memory-paths";
import { isOpenMatter, stepOfRef } from "./matter-events";
import { readMatterWithEvents } from "./matter-index-reads";

// His Undo of his Mark step done or Drop on a your move card: the one rule for whether it may still be taken back, read by
// `read_life_conversation` (its settled card), `read_matter` (a step's `undo`) and the writer (host's `undoMoveEnd`). Pure.

export type MoveEnded = Extract<Correction, { kind: "move-ended" }>;

/** Whether what his tap `end` closed is still as it left it, for his Undo to put back (`isMoveEndBack`). */
export type IsMoveEndBack = (end: MoveEnded) => boolean;

/**
 * His latest Mark step done or Drop on your move card `ref` (`move-ended`) while his Undo may still take it back: none once
 * a later word of his on one of its steps settled it again (a Reopen: his Undo, or his Reopen of the matter; an
 * `outdated`: lifting it would undo that word too), or once the matter log moved beyond the accepted end event of his tap
 * or a to-do item changed on his list (`isBack`), or once a deletion reached its card, its matter or a step (`gone`).
 */
export function moveEndToUndoOf(
  corrections: readonly Correction[],
  ref: string,
  isBack: IsMoveEndBack,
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
      (c) => c.kind === "outdated" && c.observations.some((o) => steps.has(o))
    );
  return isSettledSince ||
    [end.ref, end.matter, ...end.steps].some((r) => gone.has(r)) ||
    !isBack(end)
    ? undefined
    : end;
}

/** How long his ended your move card stays among his open requests, settled, with its Undo: about one sitting. */
export const MOVE_UNDO_SHOWN_MS = HOUR;

/**
 * His your move cards he ended within `MOVE_UNDO_SHOWN_MS` of `now` that his Undo may still take back
 * (`moveEndToUndoOf`), oldest first: the settled rows
 * the open requests keep.
 */
export const shownMoveEndsOf = (
  corrections: readonly Correction[],
  now: Date,
  isBack: IsMoveEndBack,
  gone: ReadonlySet<string>
) =>
  corrections.filter(
    (c): c is MoveEnded =>
      c.kind === "move-ended" &&
      now.getTime() - Date.parse(c.at) < MOVE_UNDO_SHOWN_MS &&
      moveEndToUndoOf(corrections, c.ref, isBack, gone) === c
  );

/**
 * The to-do items of his tap `end` his Undo changes back (`keys`), from `items` as the ledger holds them: each still as
 * his tap left it (ticked, or removed when he dropped it, at or before his tap, and his list app puts it back:
 * `canRestore`), not lost, and on the list app now on (`prefix`; none while it is off). One already back (an
 * Undo that failed partway, retried), or only lost by his lists, so never changed by his tap, is skipped; any other change since (ticked or removed again later, deleted, lost, his list app
 * turned off or switched) is `changed`, the item's title: no Undo. Pure.
 */
export function itemsToReopenOf(
  end: MoveEnded,
  items: ReadonlyMap<string, LedgerTodoItem>,
  canRestore: () => boolean,
  prefix: string | undefined
): { changed: string } | { keys: string[] } {
  const byKey = new Map([...items.values()].map((it) => [it.key, it]));
  const tapAt = Date.parse(end.at);
  const isByTap = (at: string | undefined) => Date.parse(at ?? "") <= tapAt;
  const keys: string[] = [];
  for (const key of end.items) {
    const it = byKey.get(key);
    const f = it?.fields;
    if (it && !isTickedOrRemoved(it)) {
      continue;
    }
    const isAsLeft =
      it !== undefined &&
      f !== undefined &&
      f.lost !== true &&
      prefix !== undefined &&
      it.target.startsWith(`${prefix}:`) &&
      (end.dropped
        ? f.deleted === true &&
          typeof f.list === "string" &&
          f.list !== "" &&
          isByTap(it.removedAt) &&
          canRestore()
        : f.completed === true && f.deleted !== true && isByTap(it.closedAt));
    if (!isAsLeft) {
      return { changed: typeof f?.title === "string" ? f.title : key };
    }
    keys.push(key);
  }
  return { keys };
}

/** The accepted suffix and current state from one indexed snapshot; absent if another change settled the tap. */
export function logBackOf(
  matter: string,
  anchor: string | undefined,
  steps: readonly string[],
  file: string
) {
  if (anchor === undefined || anchor === "") {
    return undefined;
  }
  const current = readMatterWithEvents(matter, deletionsNow(), file);
  if (
    !current ||
    (current.now.mergedInto !== undefined && current.now.mergedInto !== "")
  ) {
    return undefined;
  }
  const at = current.events.findIndex((e) => e.id === anchor);
  if (at === -1) {
    return undefined;
  }
  const ids = new Set(
    steps.flatMap((ref) => {
      const step = stepOfRef(current.now, ref);
      return step ? [step.id] : [];
    })
  );
  const suffix = current.events.slice(at + 1);
  if (
    !suffix.every(
      (e) =>
        e.by === "owner" &&
        e.undoes === anchor &&
        (e.kind === "reopened" ||
          (e.kind === "step_reopened" &&
            e.step !== undefined &&
            ids.has(e.step)))
    )
  ) {
    return undefined;
  }
  return { hasRestoration: suffix.length > 0, now: current.now };
}

/** Compute eligibility and completion together, without reading the index again. */
function readMoveEndUndo(end: MoveEnded) {
  const current = logBackOf(
    end.matter,
    end.matterEventId,
    end.steps,
    MATTER_LOG
  );
  if (!current) {
    return undefined;
  }
  const items = todoItemsOf(readLedger());
  const observations = end.steps.filter((ref) => ref.startsWith("obs_"));
  const reopened = reopenedAtOf(
    observations.length > 0 ? readCorrections() : []
  );
  const isUndone =
    current.hasRestoration &&
    isOpenMatter(current.now) &&
    !end.steps.some((ref) => Boolean(stepOfRef(current.now, ref)?.ending)) &&
    end.items.every((key) =>
      [...items.values()].some((it) => it.key === key && !isTickedOrRemoved(it))
    ) &&
    observations.every(
      (ref) => Date.parse(reopened.get(ref) ?? "") >= Date.parse(end.at)
    );
  return { isUndone, items };
}

export const isStoreBack = (end: MoveEnded) => {
  const state = readMoveEndUndo(end);
  return !!state && !state.isUndone;
};

/** Shared by the thread and matter read; the writer reports a changed item through its existing check. */
export const isMoveEndBack: IsMoveEndBack = (end) => {
  const state = readMoveEndUndo(end);
  return (
    !!state &&
    !state.isUndone &&
    (end.items.length === 0 ||
      "keys" in
        itemsToReopenOf(end, state.items, canRestoreTodoItems, backendPrefix()))
  );
};
