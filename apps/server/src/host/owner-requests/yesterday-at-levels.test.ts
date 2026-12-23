import { describe, expect, test } from "bun:test";

import { HOUR, iso } from "../../core/clock";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { GateFacts } from "../../memory/owner-requests/gate-verdict";
import { gateVerdictOf } from "../../memory/owner-requests/gate-verdict";
import type { Delivered } from "../../memory/owner-requests/submitted-request-events";
import type { AtLevel, Level, StoredFacts } from "./yesterday-at-levels";
import { atLevelsOf } from "./yesterday-at-levels";

// Made-up cards on a made-up day. Each real line is what the gate's rule itself said at the level he had.
const from = Date.parse("2026-12-21T00:00:00.000Z");
const to = from + 24 * HOUR;
const hour = (h: number) => from + h * HOUR;
const marginHours = PREFERENCE_DEFAULTS.cardDeadlineMarginHours;

/** The gate's line at `h` hours, from the facts it had. */
const look = (h: number, facts: Omit<GateFacts, "now">): Delivered => {
  const { rules, ...v } = gateVerdictOf({
    askedAt: hour(9),
    ...facts,
    now: new Date(hour(h)),
  });
  return {
    ...v,
    at: iso(hour(h)),
    isHisAsk: facts.isHisAsk ?? false,
    id: "dec_000000000001",
    kind: "delivered",
    rules,
    schemaVersion: 3,
  };
};
const said = ({ isAbout, result }: AtLevel) =>
  isAbout ? `about ${result}` : result;
const levels = (
  card: Pick<GateFacts, "deadline" | "push">,
  lines: Delivered[],
  real: AtLevel["result"],
  more: Partial<StoredFacts> = {}
) => {
  const all = atLevelsOf({ at: iso(hour(9)), ...card }, lines, real, {
    effectsAt: () => ({}),
    from,
    marginHours,
    to,
    ...more,
  });
  return all && [said(all.asked), said(all.high), said(all.medium)];
};

describe("yesterday at each level: Only what I ask, Urgent only, Life decides", () => {
  test("a push asked for a good moment waits at Urgent only: about, past the day or until its deadline nears that day", () => {
    const far = { deadline: iso(hour(60)), push: "good_moment" } as const;
    expect(
      levels(far, [look(9, { ...far, level: "medium" })], "pushed")
    ).toEqual(["silent", "about held", "pushed"]);
    // Regression: it buzzed at 9:00 and he answered, or his payment was seen, at noon. Neither says what he would have
    // done without the buzz, so Urgent only is never a sure `silent` nor a sure `pushed`.
    const near = { ...far, deadline: iso(hour(20)) };
    expect(
      levels(near, [look(9, { ...near, level: "medium" })], "pushed")
    ).toEqual(["silent", "about pushed", "pushed"]);
  });

  test("one asked to stay quiet is surely silent at every level", () => {
    const card = { deadline: iso(hour(60)), push: "none" } as const;
    expect(
      levels(card, [look(9, { ...card, level: "medium" })], "silent")
    ).toEqual(["silent", "silent", "silent"]);
  });

  test("only-what-i-ask: whether he asked decides it: known, it is sure; on a line from before it was kept, only about", () => {
    const card = { deadline: iso(hour(60)), push: "now" } as const;
    const his = look(9, { ...card, isHisAsk: true });
    expect(levels(card, [his], "pushed")).toEqual([
      "pushed",
      "pushed",
      "pushed",
    ]);
    const other = look(9, card);
    expect(levels(card, [other], "pushed")).toEqual([
      "silent",
      "pushed",
      "pushed",
    ]);
    const { isHisAsk: _, ...older } = other;
    expect(levels(card, [older], "pushed")).toEqual([
      "about silent",
      "pushed",
      "pushed",
    ]);
    // An ask of his is at a good moment at Urgent only too, surely.
    const soon = { ...card, push: "good_moment" } as const;
    expect(
      levels(soon, [look(9, { ...soon, isHisAsk: true })], "pushed")
    ).toEqual(["pushed", "pushed", "pushed"]);
  });

  test("only-what-i-ask: his interrupt later that day lets the waiting card through there too", () => {
    const card = { deadline: iso(hour(60)), push: "now" } as const;
    const effectsAt = (at: number) =>
      at >= hour(11) ? ({ effect: "interrupt" } as const) : {};
    const lines = [
      look(9, { ...card, badUntil: hour(12) }),
      look(11, { ...card, effect: "interrupt" }),
    ];
    expect(levels(card, lines, "pushed", { effectsAt })).toEqual([
      "pushed",
      "pushed",
      "pushed",
    ]);
  });

  test("a batch he has since deleted leaves no level sure of the push it held", () => {
    const card = { deadline: iso(hour(60)), push: "good_moment" } as const;
    expect(
      levels(
        card,
        [look(9, { ...card, batchAt: hour(18), level: "medium" })],
        "held"
      )
    ).toBeUndefined();
  });

  test("what no level changes is the same at each: urgent, his words, a sensitive subject", () => {
    const card = { deadline: iso(hour(60)), push: "now" } as const;
    for (const effects of [
      {},
      { effect: "interrupt" },
      { isSensitive: true },
      { isAlreadyTold: true },
      { effect: "quiet" },
      { batchAt: hour(30) },
    ] as const) {
      const line = look(9, { ...card, ...effects });
      const real = line.verdict === "hold" ? "held" : "pushed";
      // Only what I ask keeps back what is only urgent or batched, never what his words or a limit decided.
      const isDecided =
        "effect" in effects ||
        "isAlreadyTold" in effects ||
        "isSensitive" in effects;
      expect(levels(card, [line], real, { effectsAt: () => effects })).toEqual([
        isDecided ? real : "silent",
        real,
        real,
      ]);
    }
  });

  test("a push that would have gone the day before is `earlier`, never yesterday's", () => {
    const card = { deadline: iso(hour(20)), push: "good_moment" } as const;
    const evening = look(-10, { ...card, askedAt: hour(-10), level: "high" });
    const pushed = look(17, { ...card, level: "high" });
    expect(levels(card, [evening, pushed], "pushed")).toEqual([
      "silent",
      "pushed",
      "about earlier",
    ]);
  });

  test("nothing is said of a card whose line no level explains", () => {
    const card = { deadline: iso(hour(60)), push: "none" } as const;
    const line = look(9, { ...card, level: "medium" });
    expect(
      levels(card, [{ ...line, rules: ["good moment"] }], "silent")
    ).toBeUndefined();
    // His words then were others than those stored now.
    expect(
      levels(card, [line], "silent", {
        effectsAt: () => ({ effect: "interrupt" }),
      })
    ).toBeUndefined();
  });

  test("the level he had says what really happened, and never about, whatever the card, the moment and his words", () => {
    const LEVELS: Level[] = ["asked", "high", "medium"];
    let checked = 0;
    for (const level of LEVELS) {
      for (const push of ["now", "good_moment", "none", undefined] as const) {
        for (const due of [10, 14, 20, 23, 30, 60]) {
          for (const badUntil of [undefined, hour(11), hour(40)]) {
            for (const effects of [
              {},
              { batchAt: hour(18) },
              { batchAt: hour(30) },
              { effect: "quiet", quietUntil: hour(15) },
              { effect: "interrupt" },
            ] as const) {
              const card = {
                deadline: iso(hour(due)),
                ...(push ? { push } : {}),
              };
              const effectsAt = (at: number) =>
                "effect" in effects &&
                effects.effect === "quiet" &&
                at >= hour(15)
                  ? {}
                  : effects;
              // The gate, tick by tick: it looks again when a hold ends.
              const lines: Delivered[] = [];
              let at = 9;
              for (;;) {
                const line = look(at, {
                  ...card,
                  ...effectsAt(hour(at)),
                  ...(badUntil === undefined
                    ? {}
                    : { badSince: hour(9), badUntil }),
                  level,
                });
                lines.push(line);
                at =
                  line.until !== undefined
                    ? (Date.parse(line.until) - from) / HOUR
                    : 24;
                if (at >= 24) {
                  break;
                }
              }
              const last = lines.at(-1);
              const real =
                last?.verdict === "hold"
                  ? last.rules?.includes("only what he asks") === true
                    ? "silent"
                    : "held"
                  : last?.silent
                    ? "silent"
                    : "pushed";
              const all = levels(card, lines, real, { effectsAt });
              expect(
                all?.[LEVELS.indexOf(level)],
                JSON.stringify({ badUntil, card, effects, level, lines })
              ).toBe(real);
              checked += 1;
            }
          }
        }
      }
    }
    expect(checked).toBe(1080);
  });
});
