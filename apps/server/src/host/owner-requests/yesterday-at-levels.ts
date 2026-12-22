import { isDeepStrictEqual } from "node:util";

import type { Preferences } from "../../core/preferences";
import type {
  GateFacts,
  GateVerdict,
} from "../../memory/owner-requests/gate-verdict";
import { gateVerdictOf } from "../../memory/owner-requests/gate-verdict";
import {
  BAD_MOMENT,
  FACE_ID_INLINE,
} from "../../memory/owner-requests/owner-request-delivery";
import type {
  Delivered,
  SubmittedRequestForOwner,
} from "../../memory/owner-requests/submitted-request-events";

// What yesterday's card would have done at each interruption level: the gate's own rule (`gateVerdictOf`) run again over
// what was stored. A level follows what really happened up to the first look that depended on the level, and only from
// there is it worked out. His moment is stored only when it decided, so past that look the rule runs twice, on a free day
// and on the longest bad moment it allows: the same result is sure, two are `isAbout`. Pure; writes and sends nothing.

export type Level = Required<Preferences>["minInterruptImpact"];
const LEVELS = ["high", "medium", "low"] as const satisfies readonly Level[];

/** One card at one level. */
export interface AtLevel {
  /** What is stored can't settle it: this is the likely result, never the sure one. */
  isAbout?: true;
  /** As `YesterdayNotification.result`; `earlier`: its push would have gone before that day. */
  result: "earlier" | "held" | "pushed" | "silent";
}
export type AtLevels = Record<Level, AtLevel>;

/** What the rule needs beyond the card's own lines, as it stood at each instant. */
export interface StoredFacts {
  /** His words in force on the card at an instant (`effectsOf`). */
  effectsAt: (at: number) => Partial<GateFacts>;
  holds: NonNullable<GateFacts["holds"]>;
  /** He has marked its matter not useful; when is not read. */
  isNotUsefulNow: boolean;
  /** Whether a push the gate let through reaches his phone: `muted`, its chat is now; `unknown`, no push of it says so. */
  reach: "muted" | "sure" | "unknown";
  /** Every instant his words changed. */
  wordsChangedAt: readonly number[];
}

/** The rules of a look no level changes and no stored fact explains: the gate's failure, and a Face ID check. */
const NO_LEVEL = new Set(["face id", FACE_ID_INLINE, "gate failed"]);
/** The rules that say how his moment was: any other hides it. */
const SAYS_MOMENT = new Set([BAD_MOMENT, "good moment", "urgent"]);

const untilOf = (v: Pick<Delivered, "until"> | GateVerdict) =>
  "until" in v && v.until !== undefined ? Date.parse(v.until) : undefined;
const isSameOutcome = (v: GateVerdict, l: Delivered) =>
  v.verdict === l.verdict &&
  ("silent" in v && v.silent === true) === (l.silent === true) &&
  untilOf(v) === untilOf(l);

/** `card` at each level, `real` being what happened; undefined when no level explains what the gate wrote (a setting or his words changed since). */
export function atLevelsOf(
  card: Pick<SubmittedRequestForOwner, "at" | "deadline" | "push">,
  lines: readonly Delivered[],
  real: AtLevel["result"],
  {
    from,
    to,
    settledAt,
    ...stored
  }: StoredFacts & { from: number; settledAt?: number; to: number }
): AtLevels | undefined {
  const askedAt = Date.parse(card.at);
  const factsAt = (at: number): GateFacts => ({
    askedAt,
    deadline: card.deadline,
    holds: stored.holds,
    now: new Date(at),
    ...(card.push === undefined ? {} : { push: card.push }),
    ...stored.effectsAt(at),
  });
  /** The facts of a real look, those not stored read back from the rule it went by; none when no level gives its verdict on them. */
  const factsOf = (l: Delivered): GateFacts | undefined => {
    const has = (rule: string) => l.rules?.includes(rule) === true;
    const facts = {
      ...factsAt(Date.parse(l.at)),
      isFollowUp: has("follow-up"),
      isNotUseful: has("not useful: no push"),
    };
    const until = untilOf(l);
    // The deadline's margin cuts a wait short: its hold's end is then not the moment's own.
    return [until, undefined]
      .map((end) => ({
        ...facts,
        ...(has(BAD_MOMENT) ? { badUntil: end ?? Infinity } : {}),
        ...(has("reply time")
          ? { replyAt: end ?? askedAt + stored.holds.maxHold }
          : {}),
      }))
      .find((f) =>
        LEVELS.some((level) => {
          const v = gateVerdictOf({ ...f, level });
          return isSameOutcome(v, l) && isDeepStrictEqual(v.rules, l.rules);
        })
      );
  };
  const looks = lines
    .filter(
      (l) =>
        Date.parse(l.at) < to && l.rules?.some((r) => NO_LEVEL.has(r)) !== true
    )
    .map((line) => ({ facts: factsOf(line), line }));
  const known = looks.flatMap(({ facts, line }) =>
    facts ? [{ facts, line }] : []
  );
  if (known.length < looks.length) {
    return undefined;
  }
  const over = Math.min(settledAt ?? to, to);

  /** From the look `line`, where `level` parts from what happened: the rule run on until it lets go of the card or the day is over. */
  const runFrom = (
    { facts, line }: (typeof known)[number],
    level: Level,
    isBad: boolean,
    isNotUseful: boolean
  ): AtLevel["result"] => {
    const start = Date.parse(line.at);
    const badUntil = start + stored.holds.maxHold;
    const moment = isBad ? { badSince: start, badUntil } : {};
    const isKnown = line.rules?.some((r) => SAYS_MOMENT.has(r)) === true;
    let v = gateVerdictOf({
      ...facts,
      ...(isKnown ? {} : moment),
      level,
    });
    let at = start;
    while (v.verdict === "hold") {
      const last = at;
      at = Math.min(
        Date.parse(v.until),
        ...stored.wordsChangedAt.filter((t) => t > last)
      );
      if (at >= over) {
        // He settled it while it waited, or the day ended first.
        return over < to ? "silent" : "held";
      }
      v = gateVerdictOf({ ...factsAt(at), ...moment, isNotUseful, level });
    }
    if (v.silent === true) {
      return "silent";
    }
    return at < from ? "earlier" : "pushed";
  };

  const atLevel = (level: Level): AtLevel => {
    const parts = known.find(
      ({ facts, line }) =>
        !isSameOutcome(gateVerdictOf({ ...facts, level }), line)
    );
    if (parts === undefined) {
      return { result: real };
    }
    const [likely = "held", ...others] = [
      false,
      ...(stored.isNotUsefulNow ? [true] : []),
    ].flatMap((isNotUseful) =>
      [false, true].map((isBad) => runFrom(parts, level, isBad, isNotUseful))
    );
    const isPush = likely === "pushed" || likely === "earlier";
    const isAbout =
      others.some((r) => r !== likely) || (isPush && stored.reach !== "sure");
    return {
      ...(isAbout ? { isAbout } : {}),
      result: isPush && stored.reach === "muted" ? "silent" : likely,
    };
  };
  return {
    high: atLevel("high"),
    low: atLevel("low"),
    medium: atLevel("medium"),
  };
}
