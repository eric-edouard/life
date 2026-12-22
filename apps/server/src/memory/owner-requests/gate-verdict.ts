import { HOUR, iso, MIN } from "../../core/clock";
import type { Preferences } from "../../core/preferences";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { instructionsFor } from "../matters/instructions";
import { decidingBetween, decidingOf } from "../matters/instructions";
import { CARD_MAX_HOLD_HOURS } from "../matters/interruption-level";
import { nextTimeOfDayAt } from "./later-time";
import { BAD_MOMENT } from "./owner-request-delivery";
import type { SubmittedRequestForOwner } from "./submitted-request-events";

type Instruction = ReturnType<typeof instructionsFor>[number];

// The gate's one rule, pure: when an agent's card pushes. The gate (`agent-service/owner-requests/gate.ts`) runs it on what
// it reads now and writes the verdict; Settings' "Yesterday" runs it again on what was stored
// (`host/owner-requests/yesterday-at-levels.ts`).

/** The longest a bad moment, or his usual reply hour, holds a push. */
export const MAX_HOLD = CARD_MAX_HOLD_HOURS * HOUR;
/** A margin of 0 still pushes before the deadline, never once it passed. */
const LEAST_MARGIN = 5 * MIN;

/** The rule of a push his Only what I ask keeps back: it waits quietly, and goes only if he changes the level or his words before the deadline. */
export const ONLY_ASKED = "only what he asks";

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
  /** It follows what he just did (`followUpsOf`). */
  isFollowUp?: boolean;
  /** His thread already gave him, since the card was asked, the result of the ask it answers (`hisAskOf`). */
  isAlreadyTold?: boolean;
  /** It brings the result of an ask of his, still owed, as code checked (`hisAskOf`), never its asker's word. */
  isHisAsk?: boolean;
  /** He marked its matter not useful (his bad mark on one of its cards). */
  isNotUseful?: boolean;
  isSensitive?: boolean;
  /** His interruption level; the default when left out. */
  level?: Preferences["minInterruptImpact"];
  /** His `cardDeadlineMarginHours`; the default when left out. */
  marginHours?: number;
  now: Date;
  /** The asker's; none asked: `now` when due within `MAX_HOLD`, else `none`. */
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
 * matter he marked not useful (but by his `interrupt` or on a follow-up), an ask of his his thread already answered (but
 * by his `interrupt`). His `quiet` holds it as long as it lasts, its deadline included. His `interrupt` pushes
 * it. A follow-up to what he just did pushes at any level and moment, but one asked `none`. Then the asker's `push` at his
 * level: `none` never pushes; at Only what I ask nothing does, its deadline included, and at Urgent only `good_moment`
 * waits for its deadline's margin, but a card that answers an ask of his skips both. What is left waits for his `batch` moment, a
 * bad moment (`MAX_HOLD` at most) and, but for `now`, his reply hour; `now` waits for none that its deadline comes before.
 * No wait but `quiet` goes past the margin before its deadline: there it pushes, even in a bad moment.
 */
function verdictOf(f: GateFacts): GateVerdict {
  const now = f.now.getTime();
  const deadline = Date.parse(f.deadline);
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
  const asked = f.push ?? (deadline - now <= MAX_HOLD ? "now" : "none");
  if (asked === "none") {
    return {
      rules: [f.push ? "inbox only" : "no push asked"],
      silent: true,
      verdict: "deliver",
    };
  }
  if (level === "asked" && f.isHisAsk !== true) {
    // A hold, not a silent delivery: a change of his level or words reads the card again.
    return { rules: [ONLY_ASKED], until: iso(deadline), verdict: "hold" };
  }
  const isUrgent = asked === "now";
  const marginHours =
    f.marginHours ?? PREFERENCE_DEFAULTS.cardDeadlineMarginHours;
  const margin = deadline - Math.max(marginHours * HOUR, LEAST_MARGIN);
  const [wait] = waitsOf(f, {
    deadline,
    isUrgent,
    level,
    margin,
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

/** The rule of a card whose news his thread already gave him: he is told once. */
export const ALREADY_TOLD = "his thread already told him: no push";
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
  if (f.effect === "interrupt") {
    return undefined;
  }
  if (f.isAlreadyTold === true) {
    return ALREADY_TOLD;
  }
  return f.isNotUseful === true && !isFollowUp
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
    now: number;
  }
) {
  const isWaiting = (at: number | undefined): at is number =>
    at !== undefined && at > c.now && !(c.isUrgent && c.deadline < at);
  const badEnds = (f.badSince ?? c.now) + MAX_HOLD;
  return [
    ...(isWaiting(f.batchAt) ? [{ at: f.batchAt, rule: "batch" }] : []),
    ...(isWaiting(f.badUntil) && badEnds > c.now
      ? [{ at: Math.min(f.badUntil, badEnds), rule: BAD_MOMENT }]
      : []),
    ...(c.level === "high" && !c.isUrgent && f.isHisAsk !== true
      ? [{ at: c.margin, rule: "urgent only" }]
      : []),
    ...(!c.isUrgent &&
    isWaiting(f.replyAt) &&
    f.replyAt - (f.askedAt ?? c.now) <= MAX_HOLD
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
