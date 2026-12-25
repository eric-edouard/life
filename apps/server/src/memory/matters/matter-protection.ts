import type { MatterEvent, MatterNow } from "../../records/matter-event";
import { isOneOfTheFour, isProtectedMatter } from "../../records/matter-event";
import { sourceRefOf } from "../corrections/deletions";
import { isDerivedRefOf, parseRef } from "../refs/refs";
import type { InstantOf } from "./matter-events";
import { isActionableStepKind, isOpenMatter } from "./matter-events";
import type { FreshRead } from "./matter-support";
import { isRawReadOf } from "./matter-support";

// What Life may not let go by itself: a matter of money, legal, health or a promise, or one not judged yet
// (`isProtectedMatter`). Checked by the writer on new events, never by the fold, so a rebuild keeps past closures.

/** Whether `ref` names a line of his to-do ledger. Pure. */
export const isLedgerRef = (ref: string) => {
  const r = parseRef(ref);
  return !("error" in r) && r.kind === "matter";
};

/**
 * Whether `e` cites proof that `m` is over: a raw line other than the one that raised it (for a model's event, read
 * in this run and not merely a stored line read again), or his recorded tick or removal of a to-do item (`instants`), the one that raised it too.
 */
const hasProof = (
  e: Extract<MatterEvent, { kind: "closed" | "step_ended" }>,
  m: MatterNow,
  instants: InstantOf,
  evidence: ReadonlyMap<string, FreshRead> | undefined
) => {
  const raising = sourceRefOf(m.primary.channel, m.primary.ref);
  return e.refs.some((r) => {
    if (isDerivedRefOf(r.ref)) {
      return false;
    }
    if (isLedgerRef(r.ref)) {
      return instants(r.ref) !== undefined;
    }
    const ref = sourceRefOf(r.channel, r.ref);
    return (
      r.ref !== m.primary.ref &&
      ref !== raising &&
      (e.by !== "model" ||
        [r.ref, ref].some((x) => {
          const read = evidence?.get(x);
          return isRawReadOf(x, read) && !read?.isStoredLine;
        }))
    );
  });
};

/** Whether ending `step` leaves open matter `m` with no step to do, so its close. Pure. */
const isLastStep = (m: MatterNow, step: string) =>
  isOpenMatter(m) &&
  !m.steps.some(
    (s) => s.id !== step && !s.ending && isActionableStepKind(s.kind)
  );

/**
 * Whether Life's event `e` lets a protected matter go without his word or proof: closed as dropped or for quiet or
 * junked mail (those cite its own lines), its last step ended as dropped, or its reason lowered from one of the four.
 * `start`: the matter before its batch, so a batch can't judge it `none` then drop it.
 */
export function isLettingGoProtected(
  e: MatterEvent,
  start: MatterNow | undefined,
  m: MatterNow | undefined,
  instants: InstantOf,
  evidence: ReadonlyMap<string, FreshRead> | undefined
): boolean {
  if (e.by === "owner" || !m) {
    return false;
  }
  if (e.kind === "revised") {
    return (
      isOneOfTheFour(m.followedFor) &&
      e.followedFor !== undefined &&
      !isOneOfTheFour(e.followedFor)
    );
  }
  if (!(isProtectedMatter(m) || (start && isProtectedMatter(start)))) {
    return false;
  }
  if (e.kind === "closed") {
    // A worker retracting a step-less, non-protected Matter it opened itself (`drop_own_matter`, owner ruling 25 Dec 2026).
    if (
      e.by === "code" &&
      e.ending === "dropped" &&
      e.why === undefined &&
      m.origin === "agent" &&
      m.steps.length === 0 &&
      !isOneOfTheFour(m.followedFor) &&
      !(start && isOneOfTheFour(start.followedFor))
    ) {
      return false;
    }
    return (
      e.why !== undefined ||
      (e.ending === "dropped" && !hasProof(e, m, instants, evidence))
    );
  }
  return (
    e.kind === "step_ended" &&
    e.ending === "dropped" &&
    isLastStep(m, e.step) &&
    !hasProof(e, m, instants, evidence)
  );
}
