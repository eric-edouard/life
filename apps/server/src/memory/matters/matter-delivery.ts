import { PREFERENCE_DEFAULTS, type Preferences } from "../../core/preferences";
import type { Matter } from "../../records/matter-version";
import {
  effectOf,
  instructionsOn,
  type OwnerInstruction,
} from "../instructions";
import { subjectOfMatter } from "./matter-filter";
import { isOpen, sourceVersionsOf } from "./matter-state";

// The delivery gate: whether a matter is hidden from his inbox, whether it interrupts him now, and its mark once shown.
// Pure.

/** What a matter's last showing and its change since read (`hasChangedSinceShown`). */
type Shown = Pick<
  Matter,
  | "deadline"
  | "materialChange"
  | "notifiedDeadline"
  | "notifiedVersions"
  | "sources"
>;

type Gated = Shown &
  Pick<
    Matter,
    | "deferredAt"
    | "delivery"
    | "evidence"
    | "id"
    | "impact"
    | "people"
    | "projects"
    | "snoozedUntil"
    | "wait"
  >;

/** His `offer`/`private` and `high-impact`/`low-impact` instructions in force (`matterOverridesNow`). */
export type MatterOverrides = readonly Pick<
  OwnerInstruction,
  "at" | "effect" | "scope"
>[];

/**
 * `m` as his overrides in its scope read it (the one precedence, `effectOf`): `offer` or `private` replaces its
 * delivery, `high-impact` or `low-impact` its impact. Applied at read, never stored: replacing or deleting the line
 * gives back the observer's reading at once. Pure.
 */
export function withOverridesOf<M extends Gated>(
  m: M,
  overrides: MatterOverrides
): M {
  const on = instructionsOn(overrides, subjectOfMatter(m));
  if (on.length === 0) {
    return m;
  }
  const offer = effectOf(on, "offer", "private");
  const high = effectOf(on, "high-impact", "low-impact");
  return {
    ...m,
    ...(offer === undefined ? {} : { delivery: offer ? "offer" : "private" }),
    ...(high === undefined ? {} : { impact: high ? "high" : "low" }),
  };
}

/**
 * How `m`'s move is gated: `hidden` (matter page only) while he snoozed it or deferred it by his Later and nothing about
 * it changed since (`hasChangedSinceShown`, whoever is told of the change); `quiet` (in his inbox, at its bottom, never
 * blocking, offered or handed out: his inbox is his to clean, his rule of 6 Dec 2026) when private, uncertain or of
 * an impact below his `minInterruptImpact`, as his `overrides` read it (`withOverridesOf`; uncertain stays quiet
 * whatever they say); else none.
 */
export function matterGateOf(
  stored: Gated,
  now: Date,
  minImpact: MinImpact = PREFERENCE_DEFAULTS.minInterruptImpact,
  overrides: MatterOverrides = []
): "hidden" | "quiet" | undefined {
  const m = withOverridesOf(stored, overrides);
  if (
    (m.deferredAt && !hasChangedSinceShown(m)) ||
    (m.snoozedUntil !== null && Date.parse(m.snoozedUntil) > now.getTime())
  ) {
    return "hidden";
  }
  return m.delivery === "private" ||
    m.evidence === "uncertain" ||
    IMPACTS.indexOf(m.impact) < IMPACTS.indexOf(minImpact)
    ? "quiet"
    : undefined;
}

type MinImpact = NonNullable<Preferences["minInterruptImpact"]>;
const IMPACTS: readonly MinImpact[] = ["low", "medium", "high"];

/** Whether `m` never interrupts him (`matterGateOf` names a gate): no push, no wake, no offer. */
export const isMatterMoveHidden = (
  m: Gated,
  now: Date,
  minImpact?: MinImpact,
  overrides?: MatterOverrides
) => matterGateOf(m, now, minImpact, overrides) !== undefined;

/**
 * Server-enforced delivery gate: whether `m` interrupts the inbox or wakes an agent at `now`: open, not his to move
 * (`ownerHoldsSince`), not hidden (`isMatterMoveHidden`), and never offered before, its snooze just ended, or a
 * material change with new source versions (deferred: only that, never time alone).
 */
export function shouldInterrupt(
  m: Matter,
  now: Date,
  minImpact?: MinImpact,
  overrides?: MatterOverrides
): boolean {
  if (
    !isOpen(m) ||
    m.ownerHoldsSince ||
    isMatterMoveHidden(m, now, minImpact, overrides)
  ) {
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
