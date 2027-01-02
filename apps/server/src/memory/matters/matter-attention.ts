import { DAY } from "../../core/clock";
import type { Preferences } from "../../core/preferences";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { MatterNow } from "../../records/matter-event";
import { ASK_WITHIN_DAYS } from "../asks/what-waits";
import type { InstructionSubject, OwnerInstruction } from "./instructions";
import { effectOf, instructionsOn } from "./instructions";

export type MatterOverrides = readonly Pick<
  OwnerInstruction,
  "at" | "effect"
>[];
export type InterruptionLevel = Required<Preferences>["minInterruptImpact"];
type Impact = NonNullable<MatterNow["impact"]>;

/**
 * The level Life's own work goes by (which matters an agent takes, when a step is read again): Only what I ask quiets
 * what he is told, never what Life works on.
 */
export const workLevelOf = (level: InterruptionLevel): InterruptionLevel =>
  level === "asked" ? PREFERENCE_DEFAULTS.minInterruptImpact : level;

/** Whether `impact` is too small to lead the open requests at `level`. */
const isBelow = (impact: Impact, level: InterruptionLevel) =>
  impact === "low" || (level === "high" && impact !== "high");

/** One instruction precedence for both the current gate and the retiring book projection. */
export function withAttentionInstructions<
  M extends { delivery?: "offer" | "private"; impact?: Impact },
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
    impact?: Impact;
    /** He asked for it: he opened the matter, or his `interrupt` covers it. */
    isAsked?: boolean;
    deferredAt?: string;
    snoozedUntil?: string | null;
  },
  changed: boolean,
  now: Date,
  level: InterruptionLevel = PREFERENCE_DEFAULTS.minInterruptImpact
): "hidden" | "quiet" | undefined {
  if (
    (typeof m.deferredAt === "string" && m.deferredAt !== "" && !changed) ||
    (typeof m.snoozedUntil === "string" &&
      m.snoozedUntil !== "" &&
      Date.parse(m.snoozedUntil) > now.getTime())
  ) {
    return "hidden";
  }
  return (m.delivery ?? "private") === "private" ||
    m.evidence === "uncertain" ||
    (level === "asked" && m.isAsked !== true) ||
    isBelow(m.impact ?? "medium", level)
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
  const notifiedDeadline = notified?.deadline;
  return (
    typeof deadline === "string" &&
    deadline !== "" &&
    typeof notifiedDeadline === "string" &&
    notifiedDeadline !== "" &&
    Date.parse(deadline) < Date.parse(notifiedDeadline)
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
  isHiddenAt: (when: Date) => boolean
) => {
  const looks = dues
    .map((due) => Date.parse(due) - (ASK_WITHIN_DAYS + 1) * DAY)
    .filter((look) => look > Date.parse(at) && !isHiddenAt(new Date(look)));
  return looks.length ? Math.min(...looks) : undefined;
};

/** Current matter's explicit next look or active watch fallback; undefined when none is set (no synthetic private rechecks). */
export const nextLookOfMatter = (m: MatterNow) =>
  m.nextLook ?? m.watch?.until ?? undefined;
