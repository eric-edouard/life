import { expect, test } from "bun:test";
import { matterGateOf } from "./matter-delivery";

const NOW = new Date("2026-12-07T10:00:00.000Z");
const matter = (impact: "high" | "low" | "medium", evidence = "strong") =>
  ({
    deadline: null,
    delivery: "offer",
    evidence,
    impact,
    materialChange: "none",
    notifiedDeadline: null,
    notifiedVersions: null,
    snoozedUntil: null,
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
