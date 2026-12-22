import { HOUR, iso, MIN } from "../../core/clock";
import type { Preferences } from "../../core/preferences";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { instructionsFor } from "../matters/instructions";
import { decidingBetween, decidingOf } from "../matters/instructions";
import { nextTimeOfDayAt } from "./later-time";
import { BAD_MOMENT } from "./owner-request-delivery";
import type { SubmittedRequestForOwner } from "./submitted-request-events";

type Instruction = ReturnType<typeof instructionsFor>[number];

// The gate's one rule, pure: when an agent's card pushes. The gate (`agent-service/owner-requests/gate.ts`) runs it on what
// it reads now and writes the verdict; Settings' "Yesterday" runs it again on what was stored
// (`host/owner-requests/yesterday-at-levels.ts`).

/** His hold preferences (`cardMaxHoldHours`, `cardDeadlineMarginHours`), in ms. */
interface CardHolds {
  deadlineMargin: number;
  maxHold: number;
}
/** `preferences` as the gate takes them. Pure. */
export const cardHoldsOf = (
  p: Pick<Required<Preferences>, "cardDeadlineMarginHours" | "cardMaxHoldHours">
): CardHolds => ({
  deadlineMargin: p.cardDeadlineMarginHours * HOUR,
  maxHold: p.cardMaxHoldHours * HOUR,
});
/** A margin of 0 still pushes before the deadline, never once it passed. */
const LEAST_MARGIN = 5 * MIN;
const DEFAULT_HOLDS = cardHoldsOf(PREFERENCE_DEFAULTS);

/** What code decides; `rules` are the limits and effects that decided it, `decidedBy` his instructions behind them. */
export type GateVerdict = { decidedBy?: string[]; rules: string[] } & (
  | { silent?: true; verdict: "deliver" }
  | { until: string; verdict: "hold" }
);

/** What the verdict rests on: the card, his level, his instructions' effects on it and his moment. */
export interface GateFacts {
  /** When the card was asked (now when left out). */
  askedAt?: number;
  /** Since when a bad moment has held it, when one does (`badMomentSince`). */
  badSince?: number;
  /** Until when now is a bad moment for him (`ownerMomentNow`), when it is. */
  badUntil?: number;
  /** His `batch` moment for it (`effectsOf`), when one holds on it. */
  batchAt?: number;
  deadline: string;
  /** His instructions behind each rule that rests on them, by its name (`effectsOf`). */
  decidedBy?: Readonly<Record<string, string[]>>;
  /** `interrupt` or `quiet` in force on it, by the one precedence (`effectOf`). */
  effect?: "interrupt" | "quiet";
  /** His hold preferences (`cardHoldsOf`); his defaults when left out. */
  holds?: CardHolds;
  /** It follows what he just did (`followUpsOf`). */
  isFollowUp?: boolean;
  /** He marked its matter not useful (his bad mark on one of its cards). */
  isNotUseful?: boolean;
  isSensitive?: boolean;
  /** His interruption level; the default when left out. */
  level?: Preferences["minInterruptImpact"];
  now: Date;
  /** The asker's; none asked: `now` when due within his longest hold, else `none`. */
  push?: SubmittedRequestForOwner["push"];
  /** When the `quiet` holding it ends, when his words named a time. */
  quietUntil?: number;
  /** A draft's: his first usual reply hour in its chat after the ask (`replyAtOf`), when he answers it in batches. */
  replyAt?: number;
}

/** The card's verdict, with his instructions behind the rule that decided it (the last one named). Pure. */
export function gateVerdictOf(f: GateFacts): GateVerdict {
  const v = verdictOf(f);
  const ids = f.decidedBy?.[v.rules.at(-1) ?? ""];
  return ids ? { ...v, decidedBy: ids } : v;
}

/**
 * When a card pushes, the one rule (pure), strongest first. Never: a sensitive subject, a deadline already passed, a
 * matter he marked not useful (but by his `interrupt` or on a follow-up). His `quiet` holds it as long as it lasts, its deadline included. His `interrupt` pushes
 * it. A follow-up to what he just did pushes at any level and moment, but one asked `none`. Then the asker's `push` at his level: `none` never pushes, but at Everything, where it reads as
 * `good_moment`; `good_moment` waits for its deadline's margin at Urgent only. What is left waits for his `batch` moment, a
 * bad moment (`maxHold` at most) and, but for `now`, his reply hour; `now` waits for none that its deadline comes before.
 * No wait but `quiet` goes past the margin before its deadline: there it pushes, even in a bad moment.
 */
function verdictOf(f: GateFacts): GateVerdict {
  const now = f.now.getTime();
  const deadline = Date.parse(f.deadline);
  const { deadlineMargin, maxHold } = f.holds ?? DEFAULT_HOLDS;
  const isFollowUp = f.isFollowUp === true && f.push !== "none";
  const never = neverPushedOf(f, isFollowUp, deadline <= now);
  if (never) {
    return { rules: [never], silent: true, verdict: "deliver" };
  }
  if (f.effect === "quiet") {
    return {
      rules: ["quiet"],
      until: iso(Math.min(f.quietUntil ?? deadline, deadline)),
      verdict: "hold",
    };
  }
  if (f.effect === "interrupt" || isFollowUp) {
    return {
      rules: [f.effect === "interrupt" ? "interrupt" : "follow-up"],
      verdict: "deliver",
    };
  }
  const level = f.level ?? PREFERENCE_DEFAULTS.minInterruptImpact;
  const asked = f.push ?? (deadline - now <= maxHold ? "now" : "none");
  if (asked === "none" && level !== "low") {
    return {
      rules: [f.push ? "inbox only" : "no push asked"],
      silent: true,
      verdict: "deliver",
    };
  }
  const isUrgent = asked === "now";
  const margin = deadline - Math.max(deadlineMargin, LEAST_MARGIN);
  const [wait] = waitsOf(f, {
    deadline,
    isUrgent,
    level,
    margin,
    maxHold,
    now,
  });
  if (!wait) {
    return { rules: [isUrgent ? "urgent" : "good moment"], verdict: "deliver" };
  }
  const until = Math.min(wait.at, margin);
  return until > now
    ? { rules: [wait.rule], until: iso(until), verdict: "hold" }
    : { rules: [wait.rule, "deadline near"], verdict: "deliver" };
}

/** The rule of a card on a subject he keeps off his lock screen. */
const SENSITIVE = "sensitive: no push";

/** Why a card never pushes, whatever his level; undefined when it may. */
const neverPushedOf = (
  f: GateFacts,
  isFollowUp: boolean,
  isPastDeadline: boolean
) => {
  if (f.isSensitive === true) {
    return SENSITIVE;
  }
  if (isPastDeadline) {
    return "deadline passed: no push";
  }
  return f.isNotUseful === true && f.effect !== "interrupt" && !isFollowUp
    ? "not useful: no push"
    : undefined;
};

/** What a card's push waits for still, each to when, the longest first: none, it pushes now. */
function waitsOf(
  f: GateFacts,
  c: {
    deadline: number;
    isUrgent: boolean;
    level: Preferences["minInterruptImpact"];
    margin: number;
    maxHold: number;
    now: number;
  }
) {
  const isWaiting = (at: number | undefined): at is number =>
    at !== undefined && at > c.now && !(c.isUrgent && c.deadline < at);
  const badEnds = (f.badSince ?? c.now) + c.maxHold;
  return [
    ...(isWaiting(f.batchAt) ? [{ at: f.batchAt, rule: "batch" }] : []),
    ...(isWaiting(f.badUntil) && badEnds > c.now
      ? [{ at: Math.min(f.badUntil, badEnds), rule: BAD_MOMENT }]
      : []),
    ...(c.level === "high" && !c.isUrgent
      ? [{ at: c.margin, rule: "urgent only" }]
      : []),
    ...(!c.isUrgent &&
    isWaiting(f.replyAt) &&
    f.replyAt - (f.askedAt ?? c.now) <= c.maxHold
      ? [{ at: f.replyAt, rule: "reply time" }]
      : []),
  ].toSorted((a, b) => b.at - a.at);
}

/**
 * What of his instructions in force on a card the gate's code enforces, by the one precedence (`decidingOf`): `interrupt`
 * or `quiet` (with when it ends), and his `batch` moment. A batch counts from the later of the ask and his words, so a
 * card whose moment came is never held for the next one. `decidedBy`: which of them each rule rests on.
 */
export function effectsOf(
  list: readonly Instruction[],
  askedAt: Date
): Pick<
  GateFacts,
  "batchAt" | "decidedBy" | "effect" | "isSensitive" | "quietUntil"
> {
  const deciding = decidingBetween(list, "interrupt", "quiet");
  // Across the lines left a refusal beats a grant.
  const quiets = deciding.filter((i) => i.effect.kind === "quiet");
  // The first to end: the card is read again then, on what is left.
  const quietEnds = quiets.flatMap((i) =>
    i.until === undefined ? [] : [Date.parse(i.until)]
  );
  const batches = decidingOf(list, ["batch"]).flatMap((b) => {
    const at = nextTimeOfDayAt(
      b.effect.times ?? [],
      new Date(Math.max(askedAt.getTime(), Date.parse(b.at)))
    );
    return at === undefined ? [] : [{ at, id: b.id }];
  });
  // Of the batch lines the precedence leaves, the most restrained: the latest moment.
  const batchAt = Math.max(...batches.map((b) => b.at));
  const sensitive = list.filter((i) => i.effect.kind === "sensitive");
  const effect = quiets.length > 0 ? "quiet" : "interrupt";
  const decidedBy = {
    ...(batches.length > 0 && {
      batch: batches.filter((b) => b.at === batchAt).map((b) => b.id),
    }),
    ...(deciding.length > 0 && {
      [effect]: (quiets.length > 0 ? quiets : deciding).map((i) => i.id),
    }),
    ...(sensitive.length > 0 && { [SENSITIVE]: sensitive.map((i) => i.id) }),
  };
  return {
    ...(batches.length > 0 ? { batchAt } : {}),
    ...(Object.keys(decidedBy).length > 0 ? { decidedBy } : {}),
    ...(deciding.length > 0 ? { effect } : {}),
    ...(sensitive.length > 0 ? { isSensitive: true } : {}),
    ...(quietEnds.length > 0 ? { quietUntil: Math.min(...quietEnds) } : {}),
  };
}
