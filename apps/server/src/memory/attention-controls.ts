import { clock } from "../core/clock";
import type { AttentionControl, AttentionMatter } from "../records/attention";
import { subjectOfMatter } from "./attention-filter";
import { applyControl } from "./attention-state";
import { appendAttentionMatter, findAttentionMatter } from "./attention-store";
import { attentionPolicyHash, attentionRulesNow } from "./instructions";
import { ATTENTION_MATTERS } from "./memory-files";

// His controls on a matter (handled, dismiss, snooze, defer, ends, reopen), each one revision appended to the store with the
// policy hash of his rules now. Apart from the store, which instructions read through folds (`matter-folds.ts`).

/**
 * Applies an owner `AttentionControl` (`handled`, `dismiss`, `snooze`, `defer`, `useful`, `not_useful`, `reject_closure`)
 * to `matterId` if it exists in `file`, persisting one validated revision. Returns the matter as it now stands and
 * whether this wrote it (`isWritten`), or undefined when there is no such matter.
 */
export function recordAttentionControl(
  matterId: string,
  control: AttentionControl,
  opts: { file?: string; now?: Date } = {}
): { isWritten: boolean; matter: AttentionMatter } | undefined {
  const file = opts.file ?? ATTENTION_MATTERS;
  const current = findAttentionMatter(matterId, file);
  if (!current) {
    return undefined;
  }
  const now = opts.now ?? clock();
  const policyHash = attentionPolicyHash(
    subjectOfMatter(current),
    attentionRulesNow(now)
  );
  const next = applyControl(current, control, {
    at: now.toISOString(),
    policyHash,
  });
  // A control that changes nothing (his second take, a hand-back of what Life holds) writes no revision.
  return next === current
    ? { isWritten: false, matter: current }
    : { isWritten: true, matter: appendAttentionMatter(next, file) };
}

/**
 * Marks specific `stepRefs` on `matterId` as ended (`done` or `dismissed`) by owner word,
 * closing the whole matter only when no actionable steps remain open. Returns the new revision or undefined.
 */
export function endAttentionSteps(
  matterId: string,
  stepRefs: readonly string[],
  isDropped: boolean,
  opts: { file?: string; now?: Date } = {}
): AttentionMatter | undefined {
  const file = opts.file ?? ATTENTION_MATTERS;
  const current = findAttentionMatter(matterId, file);
  if (!current || stepRefs.length === 0) {
    return undefined;
  }
  const refs = new Set(stepRefs);
  const ending = isDropped ? ("dismissed" as const) : ("done" as const);
  const updatedSteps = current.steps.map((s) =>
    refs.has(s.ref) ? { ...s, ending } : s
  );
  const actionable = new Set([
    "promise",
    "to_do",
    "todo_item",
    "waiting_on_someone",
  ]);
  const hasOpen = updatedSteps.some((s) => actionable.has(s.kind) && !s.ending);
  const now = opts.now ?? clock();
  const at = now.toISOString();
  const policyHash = attentionPolicyHash(
    subjectOfMatter(current),
    attentionRulesNow(now)
  );
  const next: AttentionMatter = hasOpen
    ? {
        ...current,
        at,
        policyHash,
        rev: current.rev + 1,
        steps: updatedSteps,
      }
    : {
        ...current,
        at,
        closedAt: at,
        nextCheck: null,
        policyHash,
        rev: current.rev + 1,
        snoozedUntil: null,
        state: ending,
        steps: updatedSteps,
      };
  return appendAttentionMatter(next, file);
}

/**
 * Reopens a closed or `probably_done` `AttentionMatter` by owner word: rejects every ref in
 * `closingRefs` (so none of them can re-close the matter) and appends a clean open revision.
 */
export function reopenAttentionMatter(
  matterId: string,
  opts: { file?: string; now?: Date } = {}
): AttentionMatter | undefined {
  const file = opts.file ?? ATTENTION_MATTERS;
  const current = findAttentionMatter(matterId, file);
  if (!current || current.state === "open" || current.state === "offered") {
    return undefined;
  }
  const now = opts.now ?? clock();
  const policyHash = attentionPolicyHash(
    subjectOfMatter(current),
    attentionRulesNow(now)
  );
  const rejected = [
    ...new Set([
      ...(current.rejectedClosures ?? []),
      ...(current.closingRefs ?? []),
    ]),
  ];
  const { closedAt: _c, closingRefs: _k, ...openBase } = current;
  const next: AttentionMatter = {
    ...openBase,
    at: now.toISOString(),
    policyHash,
    ...(rejected.length > 0 ? { rejectedClosures: rejected } : {}),
    rev: current.rev + 1,
    snoozedUntil: null,
    state: "open",
    steps: current.steps.map(({ ending: _e, ...s }) => s),
  };
  return appendAttentionMatter(next, file);
}
