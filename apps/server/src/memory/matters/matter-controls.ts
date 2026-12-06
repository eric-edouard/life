import { clock } from "../../core/clock";
import type { Matter, MatterControl } from "../../records/matter-version";
import { matterPolicyHash, matterRulesNow } from "../instructions";
import { deletionsNow, MATTER_VERSIONS } from "../memory-files";
import { subjectOfMatter } from "./matter-filter";
import { applyControl, hisCloseOf } from "./matter-state";
import { isActionable } from "./matter-steps";
import {
  appendMatter,
  findMatter,
  isMatterVersionDeleted,
  matterVersionBefore,
  withoutDroppedOf,
} from "./matter-store";
import type { IsStoreBack } from "./move-ended";

// His controls on a matter (handled, dismiss, snooze, defer, ends, reopen), each one version appended to the store with the
// policy hash of his rules now. Apart from the store, which instructions read through folds (`matter-folds.ts`).

/**
 * Applies an owner `MatterControl` (`handled`, `dismiss`, `snooze`, `defer`, `take`, `hand_back`, `feedback`, `reopen`)
 * to `matterId` if it exists in `file`, persisting one validated version. Returns the matter as it now stands and
 * whether this wrote it (`isWritten`), or undefined when there is no such matter.
 */
export function recordMatterControl(
  matterId: string,
  control: MatterControl,
  opts: { file?: string; now?: Date } = {}
): { isWritten: boolean; matter: Matter } | undefined {
  const file = opts.file ?? MATTER_VERSIONS;
  const current = findMatter(matterId, file);
  if (!current) {
    return undefined;
  }
  const now = opts.now ?? clock();
  const policyHash = matterPolicyHash(
    subjectOfMatter(current),
    matterRulesNow(now)
  );
  const next = applyControl(current, control, {
    at: now.toISOString(),
    policyHash,
  });
  // A control that changes nothing (his second take, a hand-back of what Life holds) writes no version.
  return next === current
    ? { isWritten: false, matter: current }
    : { isWritten: true, matter: appendMatter(next, file, "owner") };
}

/**
 * Marks specific `stepRefs` on `matterId` as ended (`done` or `dismissed`) by owner word,
 * closing the whole matter only when no actionable steps remain open. Returns the new version or undefined.
 */
export function endMatterSteps(
  matterId: string,
  stepRefs: readonly string[],
  isDropped: boolean,
  opts: { file?: string; now?: Date } = {}
): Matter | undefined {
  const file = opts.file ?? MATTER_VERSIONS;
  const current = findMatter(matterId, file);
  if (!current || stepRefs.length === 0) {
    return undefined;
  }
  const refs = new Set(stepRefs);
  const ending = isDropped ? ("dismissed" as const) : ("done" as const);
  const updatedSteps = current.steps.map((s) =>
    refs.has(s.ref) ? { ...s, ending } : s
  );
  const hasOpen = updatedSteps.some((s) => isActionable(s.kind) && !s.ending);
  const now = opts.now ?? clock();
  const at = now.toISOString();
  const policyHash = matterPolicyHash(
    subjectOfMatter(current),
    matterRulesNow(now)
  );
  const next: Matter = hasOpen
    ? {
        ...current,
        at,
        policyHash,
        rev: current.rev + 1,
        steps: updatedSteps,
      }
    : {
        ...hisCloseOf(current),
        at,
        closedAt: at,
        nextLook: null,
        policyHash,
        rev: current.rev + 1,
        snoozedUntil: null,
        state: ending,
        steps: updatedSteps,
      };
  return appendMatter(next, file, "owner");
}

/**
 * Reopens a closed or `ending_unconfirmed` `Matter` by owner word (`reopen`): every ref in its `closingRefs` is
 * rejected for good, so none of them closes it again. The version written, none when it is open.
 */
export function reopenMatterVersion(
  matterId: string,
  opts: { file?: string; now?: Date } = {}
): Matter | undefined {
  const done = recordMatterControl(matterId, { kind: "reopen" }, opts);
  return done?.isWritten ? done.matter : undefined;
}

/** A matter's state as his Undo compares it: every field but when and by which rules it was written, and its version. */
const stateOf = ({
  at: _a,
  nextLook: _n,
  policyHash: _p,
  rev: _r,
  ...m
}: Matter) => m;

/**
 * The matter store before his tap wrote version `rev` of `matterId`, for his Undo: `before`, the version stored before it,
 * and `isBack` when the live version already holds it again (an Undo that failed after putting it back). Undefined
 * when there is none, when a deletion hides it (its words may be gone), or when the live version is neither: Life or he
 * changed the matter since, and putting `before` back would undo that too.
 */
export function matterBeforeTapOf(
  matterId: string,
  rev: number,
  file = MATTER_VERSIONS
) {
  const raw = matterVersionBefore(matterId, rev, file);
  const d = deletionsNow();
  // As reads show it: a version a deletion kept reading on without a source is put back without it.
  const before =
    raw && !isMatterVersionDeleted(raw, d)
      ? withoutDroppedOf(raw, d)
      : undefined;
  const live = findMatter(matterId, file);
  if (!(before && live)) {
    return;
  }
  if (live.rev === rev) {
    return { before, isBack: false };
  }
  return Bun.deepEquals(stateOf(live), stateOf(before))
    ? { before, isBack: true }
    : undefined;
}

/** Whether the store can still go back to before his tap's version `rev` of `matter` (`matterBeforeTapOf`). */
export const isStoreBack: IsStoreBack = (matter, rev) =>
  Boolean(matterBeforeTapOf(matter, rev));

/**
 * His Undo of his Mark as done or Drop on a step of `matterId`: the version before the one his tap wrote (`rev`) written
 * again as the newest, so what that tap changed (its steps' endings, a close, its holder and wait cleared) is back as
 * it was (`matterBeforeTapOf`); the live version when it already is. Undefined when it can't be.
 */
export function restoreMatterBefore(
  matterId: string,
  rev: number,
  opts: { file?: string; now?: Date } = {}
): Matter | undefined {
  const file = opts.file ?? MATTER_VERSIONS;
  const tap = matterBeforeTapOf(matterId, rev, file);
  if (!tap) {
    return undefined;
  }
  return tap.isBack
    ? findMatter(matterId, file)
    : appendMatter(
        { ...tap.before, at: (opts.now ?? clock()).toISOString() },
        file,
        "owner"
      );
}
