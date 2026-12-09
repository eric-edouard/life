import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { appendJsonl } from "../../core/files";
import type { MatterNow } from "../../records/matter-event";
import { Correction } from "../../records/observation";
import {
  INSTRUCTIONS,
  instructionsNow,
  matterOverridesNow,
  recordInstruction,
} from "../instructions";
import { CORRECTIONS, MATTER_LOG } from "../memory-files";
import {
  type MatterOverrides,
  matterGateOf,
  shouldInterrupt,
} from "./matter-delivery";
import { matterSubjectOf } from "./matter-filter";
import { isOutWith } from "./matter-list";

const NOW = new Date("2026-12-07T10:00:00.000Z");
const matter = (impact: "high" | "low" | "medium", evidence = "strong") =>
  ({
    deadline: null,
    delivery: "offer",
    evidence,
    impact,
    materialChange: "none",
    notified: undefined,
    origin: "ask",
    primary: { at: "2026-12-01T09:00:00Z", ref: "msg:gmail|test" },
    snoozedUntil: undefined,
    sources: [],
  }) as unknown as Parameters<typeof matterGateOf>[0];

test("his `minInterruptImpact` sets which matters stay quiet; an uncertain one stays quiet at `low`", () => {
  // The default, `medium`: only a low impact is quiet.
  expect(matterGateOf(matter("low"), NOW)).toBe("quiet");
  expect(matterGateOf(matter("medium"), NOW)).toBeUndefined();
  expect(matterGateOf(matter("medium"), NOW, "high")).toBe("quiet");
  expect(matterGateOf(matter("high"), NOW, "high")).toBeUndefined();
  expect(matterGateOf(matter("low"), NOW, "low")).toBeUndefined();
  expect(matterGateOf(matter("high", "uncertain"), NOW, "low")).toBe("quiet");
});

// His `offer`/`private` and `high-impact`/`low-impact` overrides, applied at read. Made-up people and matters.

const SAID = "made-up words of his";
const at = (k: number) => `2026-12-0${k}T09:00:00.000Z`;
const rule = (
  k: number,
  effect: MatterOverrides[number]["effect"],
  scope: string
) => ({ at: at(k), effect, scope });
const quietOne = {
  ...matter("low"),
  delivery: "private",
  id: "mat_x",
  people: ["person:kit"],
  projects: [],
} as Parameters<typeof matterGateOf>[0];
const live = (): MatterNow =>
  ({
    ...(quietOne as object),
    control: "life",
    deferredAt: undefined,
    lifecycle: "open",
    notified: undefined,
  }) as unknown as MatterNow;

afterEach(() => rmSync(INSTRUCTIONS, { force: true }));

test("matter-override-offer: his offer and high-impact on its person lift a private, low, strong matter's quiet gate", () => {
  expect(matterGateOf(quietOne, NOW)).toBe("quiet");
  const offerOnly = [rule(1, "offer", "person:kit")];
  // Offer alone: still below his `minInterruptImpact`, unless he lowered it.
  expect(matterGateOf(quietOne, NOW, undefined, offerOnly)).toBe("quiet");
  expect(matterGateOf(quietOne, NOW, "low", offerOnly)).toBeUndefined();
  const both = [...offerOnly, rule(2, "high-impact", "person:kit")];
  expect(matterGateOf(quietOne, NOW, undefined, both)).toBeUndefined();
  expect(shouldInterrupt(live(), NOW, undefined, both)).toBe(true);
  // Another person's override never reaches it.
  expect(
    matterGateOf(quietOne, NOW, "low", [rule(1, "offer", "person:lee")])
  ).toBe("quiet");
});

test("matter-override-precedence: a later narrower line replaces a broader one; a later broader never lifts a narrower, restraint wins", () => {
  const offered = { ...quietOne, delivery: "offer", impact: "high" } as const;
  expect(
    matterGateOf(offered, NOW, undefined, [
      rule(1, "private", "all"),
      rule(2, "offer", "matter:mat_x"),
    ])
  ).toBeUndefined();
  expect(
    matterGateOf(offered, NOW, undefined, [
      rule(1, "offer", "matter:mat_x"),
      rule(2, "private", "all"),
    ])
  ).toBe("quiet");
  expect(
    matterGateOf(offered, NOW, undefined, [
      rule(1, "low-impact", "matter:mat_x"),
      rule(2, "high-impact", "all"),
    ])
  ).toBe("quiet");
});

test("matter-override-uncertain-stays-quiet: offer and high-impact never lift uncertain evidence, his snooze or his Later", () => {
  const lift = [rule(1, "offer", "all"), rule(2, "high-impact", "all")];
  expect(
    matterGateOf({ ...quietOne, evidence: "uncertain" }, NOW, "low", lift)
  ).toBe("quiet");
  expect(
    matterGateOf(
      { ...quietOne, snoozedUntil: "2026-12-08T00:00:00.000Z" },
      NOW,
      "low",
      lift
    )
  ).toBe("hidden");
  expect(
    matterGateOf({ ...quietOne, deferredAt: at(1) }, NOW, "low", lift)
  ).toBe("hidden");
});

test("matter-override-out-wins: his out mode and his hold still block a matter he asked offered", () => {
  const lift = [rule(1, "offer", "all"), rule(2, "high-impact", "all")];
  expect(
    shouldInterrupt({ ...live(), control: "owner" }, NOW, undefined, lift)
  ).toBe(false);
  recordInstruction({ effect: "offer", said: SAID, scope: "all", text: "x" });
  recordInstruction({
    effect: "out",
    said: SAID,
    scope: "person:kit",
    text: "Nothing on Kit",
  });
  const m = live();
  const isOut = isOutWith(
    instructionsNow(),
    new Map([[m.id, m]]),
    matterSubjectOf
  );
  expect(
    isOut({ id: m.id, owedTo: [], projects: [], waitingOn: [], with: [] })
  ).toBe(true);
});

test("matter-override-undo: replacing or deleting his override gives back the observer's reading at once, the log untouched", () => {
  const logBefore = existsSync(MATTER_LOG)
    ? readFileSync(MATTER_LOG, "utf8")
    : null;
  const stored = structuredClone(quietOne);
  const gate = () => matterGateOf(stored, NOW, "low", matterOverridesNow());
  const line = recordInstruction({
    effect: "offer",
    said: SAID,
    scope: "matter:mat_x",
    text: "Show me this one",
  });
  expect(gate()).toBeUndefined();
  const back = recordInstruction({
    effect: "private",
    replaces: line.id,
    said: SAID,
    scope: "matter:mat_x",
    text: "Keep it quiet after all",
  });
  expect(gate()).toBe("quiet");
  const again = recordInstruction({
    effect: "offer",
    replaces: back.id,
    said: SAID,
    scope: "matter:mat_x",
    text: "Show it again",
  });
  expect(gate()).toBeUndefined();
  // His deletion naming the line: none in force, the stored reading again.
  const correctionsBefore = existsSync(CORRECTIONS)
    ? readFileSync(CORRECTIONS, "utf8")
    : null;
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: new Date().toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: [again.id],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  expect(gate()).toBe("quiet");
  if (correctionsBefore === null) {
    rmSync(CORRECTIONS);
  } else {
    writeFileSync(CORRECTIONS, correctionsBefore);
  }
  expect(stored).toEqual(quietOne);
  expect(existsSync(MATTER_LOG) ? readFileSync(MATTER_LOG, "utf8") : null).toBe(
    logBefore
  );
});
