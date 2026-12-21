import { describe, expect, it, spyOn } from "bun:test";

import { cachedNonBlockingState, forgetCached } from "../../core/cached";
import { SOURCES } from "../../memory/units/sources";
import { integrationsNow } from "./integrations";

const HOLDING_RETRY_MS = 10_000;
const HOLDING_HOUR_MS = 3_600_000;

const probeHoldingRetry = (
  key: string,
  read: () => number | undefined,
  scheduled: (() => Promise<void>)[]
): { isSettled: boolean; value: number | undefined } =>
  cachedNonBlockingState<number | undefined>({
    fallback: undefined,
    key,
    ms: HOLDING_HOUR_MS,
    read,
    retryNullAfter: HOLDING_RETRY_MS,
    schedule: (fn: () => Promise<void>): void => {
      scheduled.push(fn);
    },
  });

const probeAndFlush = async (
  key: string,
  read: () => number | undefined,
  scheduled: (() => Promise<void>)[]
): Promise<{ isSettled: boolean; value: number | undefined }> => {
  const result = probeHoldingRetry(key, read, scheduled);
  await scheduled.shift()?.();
  return result;
};

const runHoldingRetryCycle = async (
  key: string,
  advanceNow: (ms: number) => void,
  firstValue: number,
  staleValue: number
): Promise<unknown[]> => {
  let attempts = 0;
  const scheduled: (() => Promise<void>)[] = [];
  const readOnce = (): number | undefined => {
    attempts += 1;
    if (attempts === 1) {
      throw new Error("transient read error");
    }
    return firstValue;
  };
  const first = await probeAndFlush(key, readOnce, scheduled);
  advanceNow(HOLDING_RETRY_MS / 2);
  const within = probeHoldingRetry(key, readOnce, scheduled);
  advanceNow(HOLDING_RETRY_MS);
  await probeAndFlush(key, readOnce, scheduled);
  return [
    first.isSettled,
    within.isSettled,
    within.value,
    probeHoldingRetry(key, (): number => staleValue, scheduled),
    attempts,
  ];
};

describe("integrations-holding-retry-on-failure", (): void => {
  const startNowMs = 1_000_000;
  const firstValue = 42;
  const staleValue = 99;

  it("integrations-holding-retry-on-failure: failed or missing holding reads honor short retryNullAfter instead of full TTL", async (): Promise<void> => {
    const key = "holding:test-retry-null";
    forgetCached(key);
    let nowMs = startNowMs;
    const perfSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
    try {
      const result = await runHoldingRetryCycle(
        key,
        (ms: number): void => {
          nowMs += ms;
        },
        firstValue,
        staleValue
      );
      expect(result).toStrictEqual([
        false,
        true,
        undefined,
        { isSettled: true, value: firstValue },
        2,
      ]);
    } finally {
      perfSpy.mockRestore();
      forgetCached(key);
    }
  });
});

describe("integrations-cold-holding-withholds-howfarback", (): void => {
  it("integrations-cold-holding-withholds-howfarback: integrationsNow withholds AI howFarBack choices while any holding cache is cold", async (): Promise<void> => {
    const withHolding = SOURCES.filter((d): boolean => Boolean(d.holding));
    for (const d of withHolding) {
      forgetCached(`holding:${d.name}`);
    }
    try {
      const cold = await integrationsNow(new Date("2026-11-28T12:00:00Z"), {
        readEngineCheck: () =>
          Promise.resolve({
            credits: 0,
            host: "api.anthropic.com",
            installed: true,
            keys: [],
            online: true,
            signedIn: true,
          }),
        voiceStatus: () => Promise.resolve({ line: "Off" }),
      });
      const aiCold = cold.find((i): boolean => i.id === "ai");
      expect(aiCold?.howFarBack).toBeUndefined();
    } finally {
      for (const d of withHolding) {
        forgetCached(`holding:${d.name}`);
      }
    }
  });
});
