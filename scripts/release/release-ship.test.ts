import { describe, expect, test as it } from "bun:test";

import type { ShipIo } from "./release-ship";
import { parseShipVersion, waitForPromotionToInclude } from "./release-ship";

const TARGET = "a".repeat(40);
const LIMITS = { pollMs: 1, waitMs: 10 };

const fakeShipIo = (
  steps: {
    fetched?: boolean;
    note?: string;
    paused?: boolean;
    phase?: string;
    promoted?: boolean;
  }[]
): { io: ShipIo; kicks: number[] } => {
  const kicks: number[] = [];
  let poll = 0;
  let now = 0;
  const current = () => steps[Math.min(poll, steps.length - 1)] ?? {};
  const io: ShipIo = {
    fetchProduction: () => current().fetched ?? true,
    isPromoted: () => current().promoted ?? false,
    kickNow: () => {
      kicks.push(poll);
    },
    log: () => undefined,
    now: () => now,
    readState: () => ({
      note: current().note,
      paused: current().paused ?? false,
      phase: current().phase ?? "idle",
    }),
    sleep: () => {
      poll += 1;
      now += 1;
      return Promise.resolve();
    },
  };
  return { io, kicks };
};

describe("parseShipVersion", () => {
  it("accepts omitted or valid vX.Y.0 tags and rejects malformed or extra args", () => {
    expect(parseShipVersion([])).toBeUndefined();
    expect(parseShipVersion(["v1.0.0"])).toBe("v1.0.0");
    expect(parseShipVersion(["v0.22.0"])).toBe("v0.22.0");
    for (const bad of [
      ["v1.0.1"],
      ["1.0.0"],
      ["v1.0.0-beta.1"],
      ["v1.0.0", "extra"],
    ]) {
      expect(() => parseShipVersion(bad)).toThrow();
    }
  });
});

describe("waitForPromotionToInclude", () => {
  it("returns immediately without kicking when production already includes target", async () => {
    const { io, kicks } = fakeShipIo([{ promoted: true }]);
    await waitForPromotionToInclude(io, TARGET, LIMITS);
    expect(kicks).toEqual([]);
  });

  it("kicks promote.sh now whenever idle and retries across transient fetch failures", async () => {
    const { io, kicks } = fakeShipIo([
      { fetched: false, phase: "idle", promoted: false },
      { phase: "hosted", promoted: false },
      { phase: "idle", promoted: false },
      { phase: "hosted", promoted: false },
      { promoted: true },
    ]);
    await waitForPromotionToInclude(io, TARGET, LIMITS);
    expect(kicks).toEqual([0, 2]);
  });

  it("fails loudly when promotion is paused or escalated", async () => {
    const paused = fakeShipIo([{ paused: true, phase: "idle" }]);
    await expect(
      waitForPromotionToInclude(paused.io, TARGET, LIMITS)
    ).rejects.toThrow("Promotion is paused");

    const escalated = fakeShipIo([
      { note: "2 failed attempts", phase: "escalated" },
    ]);
    await expect(
      waitForPromotionToInclude(escalated.io, TARGET, LIMITS)
    ).rejects.toThrow("Promotion escalated (2 failed attempts)");
  });

  it("times out cleanly when promotion never reaches target", async () => {
    const { io } = fakeShipIo([{ phase: "hosted", promoted: false }]);
    await expect(
      waitForPromotionToInclude(io, TARGET, { pollMs: 1, waitMs: 3 })
    ).rejects.toThrow("Timed out waiting for origin/production");
  });
});
