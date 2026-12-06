import type { AttentionMatter } from "../records/attention";
import { isOpen, sourceVersionsOf } from "./attention-state";

// The delivery gate: whether a matter is hidden from his inbox, whether it interrupts him now, and its mark once shown.
// Pure.

/** What a matter's last showing and its change since read (`hasChangedSinceShown`). */
type Shown = Pick<
  AttentionMatter,
  | "deadline"
  | "materialChange"
  | "notifiedDeadline"
  | "notifiedVersions"
  | "sources"
>;

/**
 * Whether `m` is hidden from inbox interruptions (matter page only: private, uncertain, low impact, snoozed, or deferred
 * by his Later while nothing about it changed since, `hasChangedSinceShown`, whoever is told of the change).
 */
export function isAttentionMoveHidden(
  m: Shown &
    Pick<
      AttentionMatter,
      "deferredAt" | "delivery" | "evidence" | "impact" | "snoozedUntil"
    >,
  now: Date
): boolean {
  if (
    m.delivery === "private" ||
    m.evidence === "uncertain" ||
    m.impact === "low" ||
    (m.deferredAt && !hasChangedSinceShown(m))
  ) {
    return true;
  }
  return m.snoozedUntil !== null && Date.parse(m.snoozedUntil) > now.getTime();
}

/**
 * Server-enforced delivery gate: whether `m` interrupts the inbox or wakes an agent at `now`: open, not his to move
 * (`ownerHoldsSince`), not hidden (`isAttentionMoveHidden`), and never offered before, its snooze just ended, or a
 * material change with new source versions (deferred: only that, never time alone).
 */
export function shouldInterrupt(m: AttentionMatter, now: Date): boolean {
  if (!isOpen(m) || m.ownerHoldsSince || isAttentionMoveHidden(m, now)) {
    return false;
  }
  return (
    m.deferredAt !== undefined ||
    m.notifiedAt === null ||
    m.snoozedUntil !== null ||
    hasChangedSinceShown(m)
  );
}

/** New source versions since it was last shown, with a material change (a deadline only when it moved earlier). Pure. */
export function hasChangedSinceShown(m: Shown): boolean {
  if (
    m.notifiedVersions === sourceVersionsOf(m.sources) ||
    m.materialChange === "none"
  ) {
    return false;
  }
  if (m.materialChange !== "deadline_advanced") {
    return true;
  }
  const deadlineMs = m.deadline ? Date.parse(m.deadline) : null;
  const prevDeadlineMs = m.notifiedDeadline
    ? Date.parse(m.notifiedDeadline)
    : null;
  return (
    deadlineMs !== null &&
    prevDeadlineMs !== null &&
    deadlineMs < prevDeadlineMs
  );
}

/** Marks an attention matter as offered/notified at `at`, recording `notifiedVersions` and clearing `snoozedUntil`. */
export function markOffered(m: AttentionMatter, at: string): AttentionMatter {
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
