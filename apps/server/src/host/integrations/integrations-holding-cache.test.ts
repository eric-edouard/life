import { describe, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { cachedNonBlockingState, forgetCached } from "../../core/cached";
import { SOURCES } from "../../memory/units/sources";
import { archiveDb } from "../../sources/archive/archived";
import { OVERVIEW_READS } from "../status/read-overview";
import { integrationsNow, offHoldingsOf } from "./integrations";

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

describe("integrations-first-copy-count-is-kept-apart", (): void => {
  it("integrations-first-copy-count-is-kept-apart: a count the overview took mid-copy never stands once the copy is done", async (): Promise<void> => {
    const grown = SOURCES.find((d): boolean => d.name === "phone");
    if (grown?.store === undefined) {
      throw new Error("the phone source has no archive");
    }
    const { holding, store } = grown;
    let isDone = false;
    grown.store = { ...store, hasFirstCopy: (): boolean => isDone };
    grown.holding = (): ReturnType<NonNullable<typeof holding>> => ({
      count: isDone ? 5000 : 500,
      earliest: isDone ? "2015-01-01" : "2026-01-01",
      noun: "calls",
    });
    mkdirSync(dirname(archiveDb("phone")), { recursive: true });
    const isMade = !existsSync(archiveDb("phone"));
    if (isMade) {
      writeFileSync(archiveDb("phone"), "");
    }
    const countOf = async (): Promise<number | undefined> => {
      const { held } = await OVERVIEW_READS.holdings();
      return held.get("phone")?.count;
    };
    const forget = (): void => {
      forgetCached("holding:phone");
      forgetCached("holding:phone:first");
    };
    forget();
    try {
      expect(await countOf()).toBe(500);
      isDone = true;
      expect(await countOf()).toBe(5000);
      const here = offHoldingsOf(new Set()).get("phone");
      expect(here?.count).toBe(5000);
    } finally {
      grown.store = store;
      grown.holding = holding;
      forget();
      if (isMade) {
        rmSync(archiveDb("phone"));
      }
    }
  });
});
