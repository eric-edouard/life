import { describe, expect, it } from "bun:test";

import { cachedNonBlockingState, forgetCached } from "../../core/cached";
import type { HoldingNoun } from "../../sources/shared/contract";
import { backfillLineOf } from "./integrations";

const READING = /^reading \d{4}, about \d+ hours? left$/;

const holding = (
  count: number,
  earliest: string | null = "2020-01-01T00:00:00.000Z",
  noun: HoldingNoun = "messages"
) => ({ count, earliest, noun });

describe("integrations-backfill-once-on-ai", (): void => {
  const msgCount = 12_000;
  const mailCount = 500;
  const weekDuration = 60;

  it("integrations-backfill-once-on-ai: computes one global backfill line for AI across ready sources", (): void => {
    const sources = [
      {
        holding: holding(msgCount, "2019-03-04T00:00:00.000Z"),
        name: "whatsapp",
      },
      {
        holding: holding(mailCount, "2023-01-01T00:00:00.000Z"),
        name: "gmail",
      },
    ];
    expect(
      backfillLineOf({
        engine: "claude",
        from: "2026-11-01",
        name: "ai",
        on: true,
        paused: false,
        sources,
        state: { weeks: {} },
        today: "2026-11-28",
      })
    ).toMatch(READING);
    expect(
      backfillLineOf({
        engine: "claude",
        from: "2026-11-01",
        name: "ai",
        on: true,
        paused: false,
        sources,
        state: {
          phaseB: "done",
          weeks: {
            "2026-11-01": weekDuration,
            "2026-11-08": weekDuration,
            "2026-11-15": weekDuration,
          },
        },
        today: "2026-11-28",
      })
    ).toBeUndefined();
  });
});

describe("integrations-holding-nonblocking", (): void => {
  const cacheTtlMs = 60_000;
  const firstValue = 42;
  const staleValue = 99;

  it("integrations-holding-nonblocking: returns fallback on cold cache and serves warmed holding on next call", async (): Promise<void> => {
    const key = "holding:test-nonblocking";
    forgetCached(key);
    let runs = 0;
    const scheduled: (() => Promise<void>)[] = [];
    const cold = cachedNonBlockingState({
      fallback: 0,
      key,
      ms: cacheTtlMs,
      read: () => {
        runs += 1;
        return firstValue;
      },
      schedule: (fn): void => {
        scheduled.push(fn);
      },
    }).value;
    expect([cold, runs, scheduled.length]).toStrictEqual([0, 0, 1]);
    await scheduled[0]?.();
    const warm = cachedNonBlockingState({
      fallback: 0,
      key,
      ms: cacheTtlMs,
      read: () => staleValue,
    }).value;
    expect([warm, runs]).toStrictEqual([firstValue, 1]);
    forgetCached(key);
  });
});
