import { isDeepStrictEqual } from "node:util";

import type { Preferences } from "../../core/preferences";
import type {
  GateFacts,
  GateVerdict,
} from "../../memory/owner-requests/gate-verdict";
import {
  ALREADY_TOLD,
  gateVerdictOf,
  MAX_HOLD,
  ONLY_ASKED,
} from "../../memory/owner-requests/gate-verdict";
import {
  BAD_MOMENT,
  FACE_ID_INLINE,
  STANDING_SEND,
} from "../../memory/owner-requests/owner-request-delivery";
import type {
  Delivered,
  SubmittedRequestForOwner,
} from "../../memory/owner-requests/submitted-request-events";

// What yesterday's card would have done at each interruption level: the gate's own rule (`gateVerdictOf`) run again over
// what was stored. A level follows what really happened up to the first look it would have decided otherwise. That look is
// sure only where it settles the card by itself, silent for good; past it, his moment, his answer and his words would have
// been others, so a push or a wait is `isAbout`. Under Only what I ask a card waits unpushed until a
// later look lets it through: `isAbout` when the look doesn't say whether he asked (`Delivered.isHisAsk`, absent before
// 23 Dec 2026). Pure; writes and sends nothing.

export type Level = Required<Preferences>["minInterruptImpact"];
const LEVELS = ["asked", "high", "medium"] as const satisfies readonly Level[];

/** One card at one level. */
export interface AtLevel {
  /** The likely result, never a sure one: what came after the look that differs is not known. */
  isAbout?: true;
  /** As `YesterdayNotification.result`; `earlier`: its push would have gone before that day. */
  result: "earlier" | "held" | "pushed" | "silent";
}
export type AtLevels = Record<Level, AtLevel>;

/** What the rule needs beyond the card's own lines. */
export interface StoredFacts {
  /** His words in force on the card at an instant (`effectsOf`). */
  effectsAt: (at: number) => Partial<GateFacts>;
  marginHours: number;
}

/** The rules of a look no level changes and no stored fact explains: the gate's failure, a Face ID check, and a send under his standing permission. */
const NO_LEVEL = new Set([
  "face id",
  FACE_ID_INLINE,
  STANDING_SEND,
  "gate failed",
]);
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
    effectsAt,
    from,
    marginHours,
    to,
  }: StoredFacts & { from: number; to: number }
): AtLevels | undefined {
  const askedAt = Date.parse(card.at);
  const factsAt = (at: number): GateFacts => ({
    askedAt,
    deadline: card.deadline,
    marginHours,
    now: new Date(at),
    ...(card.push === undefined ? {} : { push: card.push }),
    ...effectsAt(at),
  });
  /** The facts of a real look, those not stored read back from the rule it went by; none when no level gives its verdict on them. */
  const factsOf = (l: Delivered): GateFacts | undefined => {
    const has = (rule: string) => l.rules?.includes(rule) === true;
    const facts = {
      ...factsAt(Date.parse(l.at)),
      isFollowUp: has("follow-up"),
      ...(l.isHisAsk === undefined ? {} : { isHisAsk: l.isHisAsk }),
      isAlreadyTold: has(ALREADY_TOLD),
      isNotUseful: has("not useful: no push"),
    };
    const until = untilOf(l);
    // The deadline's margin cuts a wait short: its hold's end is then not the moment's own.
    return [until, undefined]
      .map((end) => ({
        ...facts,
        ...(has(BAD_MOMENT) ? { badUntil: end ?? Infinity } : {}),
        ...(has("reply time") ? { replyAt: end ?? askedAt + MAX_HOLD } : {}),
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
  const atLevel = (level: Level): AtLevel => {
    let waits: AtLevel | undefined;
    for (const { facts, line } of known) {
      const v = gateVerdictOf({ ...facts, level });
      if (isSameOutcome(v, line)) {
        waits = undefined;
        continue;
      }
      if (v.rules.includes(ONLY_ASKED)) {
        waits = {
          ...(line.isHisAsk === undefined ? { isAbout: true } : {}),
          result: "silent",
        };
        continue;
      }
      if (v.verdict === "deliver" && v.silent === true) {
        return { result: "silent" };
      }
      const pushesAt = untilOf(v) ?? Date.parse(line.at);
      return {
        isAbout: true,
        result:
          pushesAt >= to ? "held" : pushesAt < from ? "earlier" : "pushed",
      };
    }
    return waits ?? { result: real };
  };
  return {
    asked: atLevel("asked"),
    high: atLevel("high"),
    medium: atLevel("medium"),
  };
}
