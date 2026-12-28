import { describe, expect, test as it } from "bun:test";

import type { SpeculativeRelease } from "./release-cut-state";
import type { ShipIo } from "./release-ship";
import { parseShipVersion, waitForPromotionToInclude } from "./release-ship";

const TARGET = "a".repeat(40);
const REPAIRED = "b".repeat(40);
const LIMITS = { pollMs: 1, waitMs: 10 };

const fakeShipIo = (
  steps: {
    candidate?: string;
    fetched?: boolean;
    note?: string;
    paused?: boolean;
    phase?: string;
    promoted?: boolean;
  }[],
  overrides: Partial<ShipIo> = {}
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
      candidate: current().candidate,
      note: current().note,
      paused: current().paused ?? false,
      phase: current().phase ?? "idle",
    }),
    sleep: () => {
      poll += 1;
      now += 1;
      return Promise.resolve();
    },
    ...overrides,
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

  it("triggers speculative signing once when candidate enters hosted, avoids duplicates, and cleans up on supersession", async () => {
    const started: string[] = [];
    const approved: string[] = [];
    let cleared = 0;
    let storedSpec: SpeculativeRelease | undefined;

    const { io } = fakeShipIo(
      [
        { candidate: TARGET, phase: "approval", promoted: false },
        { candidate: TARGET, phase: "hosted", promoted: false },
        { candidate: TARGET, phase: "hosted", promoted: false },
        { candidate: REPAIRED, phase: "hosted", promoted: false },
        { promoted: true },
      ],
      {
        clearSpeculative: () => {
          cleared += 1;
          storedSpec = undefined;
          return Promise.resolve();
        },
        readSpeculative: () => Promise.resolve(storedSpec),
        startSpeculative: ({ candidate }) => {
          started.push(candidate);
          const rcTag = `v0.25.0-rc.${candidate.slice(0, 8)}`;
          storedSpec = {
            auditReceiptHash: "",
            authorizedAt: "2026-12-28T00:00:00Z",
            candidate,
            header: "Life v0.25.0",
            intendedVersion: "v0.25.0",
            notesPath: "/tmp/notes.md",
            notesSha256: "",
            rcTag,
            verifierReceiptHash: "none",
          };
          return Promise.resolve({
            intendedVersion: "v0.25.0",
            rcTag,
            reusedExisting: false,
          });
        },
        startSpeculativeApproval: ({ rcTag }) => {
          approved.push(rcTag);
        },
      }
    );

    await waitForPromotionToInclude(io, TARGET, LIMITS, "v0.25.0");
    expect(started).toEqual([TARGET, REPAIRED]);
    expect(approved).toEqual([
      `v0.25.0-rc.${TARGET.slice(0, 8)}`,
      `v0.25.0-rc.${REPAIRED.slice(0, 8)}`,
    ]);
    expect(cleared).toBe(1);
  });
});
