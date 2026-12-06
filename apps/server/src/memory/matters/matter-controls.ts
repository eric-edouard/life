import { clock } from "../../core/clock";
import type { Matter, MatterControl } from "../../records/matter-version";
import { matterPolicyHash, matterRulesNow } from "../instructions";
import { MATTER_VERSIONS } from "../memory-files";
import { subjectOfMatter } from "./matter-filter";
import { applyControl, hisCloseOf } from "./matter-state";
import { isActionable } from "./matter-steps";
import { appendMatter, findMatter, matterVersionBefore } from "./matter-store";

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
    : { isWritten: true, matter: appendMatter(next, file) };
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
  return appendMatter(next, file);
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

/**
 * His Undo of his Mark as done or Drop on a step of `matterId`: the version stored before the one his tap wrote (`rev`)
 * written again as the newest, so what that tap changed (its steps' endings, a close, its holder and wait cleared) is
 * back as it was. Only while his tap's version is still the live one (`moveEndToUndoOf`); undefined otherwise.
 */
export function restoreMatterBefore(
  matterId: string,
  rev: number,
  opts: { file?: string; now?: Date } = {}
): Matter | undefined {
  const file = opts.file ?? MATTER_VERSIONS;
  const before = matterVersionBefore(matterId, rev, file);
  if (findMatter(matterId, file)?.rev !== rev || !before) {
    return undefined;
  }
  return appendMatter(
    { ...before, at: (opts.now ?? clock()).toISOString(), rev: rev + 1 },
    file
  );
}
