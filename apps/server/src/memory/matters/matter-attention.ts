import { DAY, iso } from "../../core/clock";
import { digest } from "../../core/hash";
import type { Preferences } from "../../core/preferences";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import type {
  InstructionSubject,
  OwnerInstruction,
} from "../ledger/instructions";
import { effectOf, instructionsOn } from "../ledger/instructions";
import { isOwedByHim } from "./matter-steps";

export type MatterOverrides = readonly Pick<
  OwnerInstruction,
  "at" | "effect" | "scope"
>[];
export type MinImpact = NonNullable<Preferences["minInterruptImpact"]>;
const IMPACTS: readonly MinImpact[] = ["low", "medium", "high"];

/** One instruction precedence for both the current gate and the retiring book projection. */
export function withAttentionInstructions<
  M extends { delivery?: "offer" | "private"; impact?: MinImpact },
>(m: M, subject: InstructionSubject, instructions: MatterOverrides): M {
  const on = instructionsOn(instructions, subject);
  const offer = effectOf(on, "offer", "private");
  const high = effectOf(on, "high-impact", "low-impact");
  return {
    ...m,
    ...(offer === undefined ? {} : { delivery: offer ? "offer" : "private" }),
    ...(high === undefined ? {} : { impact: high ? "high" : "low" }),
  };
}

/** Attention facts only: no stored matter shape and no reads. */
export function attentionGateOf(
  m: {
    delivery?: "offer" | "private";
    evidence?: "strong" | "uncertain";
    impact?: MinImpact;
    deferredAt?: string;
    snoozedUntil?: string | null;
  },
  changed: boolean,
  now: Date,
  minImpact: MinImpact = PREFERENCE_DEFAULTS.minInterruptImpact
): "hidden" | "quiet" | undefined {
  if (
    (m.deferredAt && !changed) ||
    (m.snoozedUntil && Date.parse(m.snoozedUntil) > now.getTime())
  ) {
    return "hidden";
  }
  return (m.delivery ?? "private") === "private" ||
    m.evidence === "uncertain" ||
    IMPACTS.indexOf(m.impact ?? "medium") < IMPACTS.indexOf(minImpact)
    ? "quiet"
    : undefined;
}

/** Material change with genuinely new sources; a deadline change only when earlier. */
export function changedSinceShownOf(
  versions: string,
  notified: { versions: string; deadline: string | null } | undefined,
  change: string | undefined,
  deadline: string | null | undefined
) {
  if (notified?.versions === versions || (change ?? "none") === "none") {
    return false;
  }
  if (change !== "deadline_advanced") {
    return true;
  }
  return (
    !!deadline &&
    !!notified?.deadline &&
    Date.parse(deadline) < Date.parse(notified.deadline)
  );
}

/** One interruption rule shared by the indexed gate and the retiring eval. */
export const interruptsOf = (
  open: boolean,
  held: boolean,
  gate: "hidden" | "quiet" | undefined,
  deferred: boolean,
  shown: boolean,
  snoozed: boolean,
  changed: boolean
) =>
  open &&
  !held &&
  gate === undefined &&
  (deferred || !shown || snoozed || changed);

/** The earliest future ask boundary not hidden by the matter's attention gate. */
export const askLookAtOf = (
  dues: readonly string[],
  at: string,
  askWithinDays: number,
  isHiddenAt: (when: Date) => boolean
) => {
  const looks = dues
    .map((due) => Date.parse(due) - (askWithinDays + 1) * DAY)
    .filter((look) => look > Date.parse(at) && !isHiddenAt(new Date(look)));
  return looks.length ? Math.min(...looks) : undefined;
};

/**
 * The private recheck of a matter given no check of its own: 1 to 14 days after its latest event, 30 once nothing new
 * came for 30 days, 90 for 90 (fewer looks a night as quiet matters add up), the day fixed by its id so they spread
 * over the nights. A matter with an open step he owes stays within 14 days however quiet: its card is on his home, and
 * the quietest are the likeliest done or past (case quiet-step-never-looked-at). Never itself a reason to interrupt. Pure.
 */
export function matterRecheckOf(m: {
  id: string;
  lastEventAt: string;
  sources?: readonly { at: string }[];
  steps: readonly { ending?: string; kind?: string }[];
}): string {
  const atMs = Date.parse(m.lastEventAt);
  const quietMs =
    atMs - Math.max(...(m.sources ?? []).map((s) => Date.parse(s.at)), 0);
  const isHisStepOpen = m.steps.some(
    (s) => isOwedByHim(s.kind ?? "to_do") && !s.ending
  );
  const spread =
    (isHisStepOpen
      ? undefined
      : [90, 30].find((days) => quietMs >= days * DAY)) ?? 14;
  const offset = 1 + (Number.parseInt(digest("sha256", m.id, 8), 16) % spread);
  return iso(atMs + offset * DAY);
}

/** Current matter's private next look, sharing the one recheck calculation and primary-first sources. */
export const nextLookOfMatter = (m: MatterNow) =>
  m.nextLook ??
  m.watch?.until ??
  matterRecheckOf({
    ...m,
    sources: sourcesOfMatter(m),
  });
