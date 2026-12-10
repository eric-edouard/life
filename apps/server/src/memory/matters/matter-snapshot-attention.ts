import type { Matter } from "../../records/matter-version";
import {
  attentionGateOf,
  changedSinceShownOf,
  interruptsOf,
  type MatterOverrides,
  type MinImpact,
  withAttentionInstructions,
} from "./matter-attention";
import { subjectOfMatter } from "./matter-filter";
import { isOpen, sourceVersionsOf } from "./matter-state";

/** Retiring book-only instruction projection (#2881, row 10). */
export const snapshotWithOverridesOf = (
  m: Matter,
  overrides: MatterOverrides
) => withAttentionInstructions(m, subjectOfMatter(m), overrides);

const changedOf = (m: Matter) =>
  changedSinceShownOf(
    sourceVersionsOf(m.sources),
    m.notifiedVersions === null
      ? undefined
      : { deadline: m.notifiedDeadline, versions: m.notifiedVersions },
    m.materialChange,
    m.deadline
  );

/** Retiring sweep-only gate (#2881, row 8). */
export const snapshotIsMatterMoveHidden = (
  m: Matter,
  now: Date,
  minImpact?: MinImpact,
  overrides: MatterOverrides = []
) =>
  attentionGateOf(
    withAttentionInstructions(m, subjectOfMatter(m), overrides),
    changedOf(m),
    now,
    minImpact
  ) !== undefined;

/** Retiring eval-only interruption gate (#2881, row 7b). */
export const snapshotShouldInterrupt = (
  m: Matter,
  now: Date,
  minImpact?: MinImpact,
  overrides: MatterOverrides = []
) =>
  interruptsOf(
    isOpen(m),
    !!m.ownerHoldsSince,
    attentionGateOf(
      withAttentionInstructions(m, subjectOfMatter(m), overrides),
      changedOf(m),
      now,
      minImpact
    ),
    m.deferredAt !== undefined,
    m.notifiedAt !== null,
    m.snoozedUntil !== null,
    changedOf(m)
  );

/** Marks a matter as offered/notified at `at`, recording `notifiedVersions` and clearing `snoozedUntil`. */
export function markOffered(m: Matter, at: string): Matter {
  const { deferredAt: _d, ...rest } = m;
  return {
    ...rest,
    at,
    notifiedAt: at,
    notifiedDeadline: m.deadline,
    notifiedVersions: sourceVersionsOf(m.sources),
    rev: m.rev + 1,
    snoozedUntil: null,
    state: "offered",
  };
}
