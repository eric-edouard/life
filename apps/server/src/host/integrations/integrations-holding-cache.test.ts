import { describe, expect, it, spyOn } from "bun:test";

import { cachedNonBlockingState, forgetCached } from "../../core/cached";
import { appHere, SOURCES } from "../../memory/units/sources";
import * as macAccess from "../setup/mac-access";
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

describe("whatsapp-first-copy-short-holding-cache", (): void => {
  it("uses a short-lived holding cache while WhatsApp first copy runs and refreshes on completion", async (): Promise<void> => {
    const wa = SOURCES.find((d) => d.name === "whatsapp");
    if (!wa || !appHere(wa) || wa.isFirstCopyInProgress === undefined) {
      return;
    }
    let nowMs = 10_000_000;
    let copying = true;
    let count = 2000;
    const perfSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
    const fdaSpy = spyOn(macAccess, "readFullDiskAccess").mockReturnValue(
      "done"
    );
    const missingSpy = spyOn(wa, "missing").mockReturnValue(undefined);
    const absentSpy = spyOn(wa, "storeAbsent").mockReturnValue(false);
    const newestSpy = spyOn(wa, "newest").mockReturnValue({
      at: "2020-01-01T00:00:00.000Z",
    });
    const copySpy = spyOn(wa, "isFirstCopyInProgress").mockImplementation(
      () => copying
    );
    const holdingSpy = spyOn(wa, "holding").mockImplementation(() => ({
      count,
      earliest: "2020-01-01T00:00:00.000Z",
      noun: "messages",
    }));
    const readOnce = () =>
      integrationsNow(new Date("2026-12-21T10:00:00.000Z"), {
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
    const flush = () =>
      new Promise<void>((r) => {
        setTimeout(r, 15);
      });
    try {
      forgetCached("integration mac");
      forgetCached("newest:whatsapp");
      forgetCached("holding:whatsapp");
      // First read schedules background holding fill.
      await readOnce();
      await flush();
      const first = (await readOnce()).find((i) => i.id === "network:whatsapp");
      expect(first?.backfill).toBe(
        "Copying WhatsApp chats (2,000 archived records saved)"
      );

      // Advance 6 s (past 5 s copying TTL, well below 1 h TTL): refreshes count to 4,000.
      count = 4000;
      nowMs += 6000;
      await readOnce();
      await flush();
      const second = (await readOnce()).find(
        (i) => i.id === "network:whatsapp"
      );
      expect(second?.backfill).toBe(
        "Copying WhatsApp chats (4,000 archived records saved)"
      );

      // Completion transition: even 1 s later, completion forgets the short cache and refreshes to final count.
      copying = false;
      count = 5200;
      nowMs += 6000;
      await readOnce();
      await flush();
      const done = (await readOnce()).find((i) => i.id === "network:whatsapp");
      expect(done?.holds).toBe("5,200 messages since 2020");
      expect(done?.backfill).toBeUndefined();
    } finally {
      perfSpy.mockRestore();
      fdaSpy.mockRestore();
      missingSpy.mockRestore();
      absentSpy.mockRestore();
      newestSpy.mockRestore();
      copySpy.mockRestore();
      holdingSpy.mockRestore();
      forgetCached("integration mac");
      forgetCached("newest:whatsapp");
      forgetCached("holding:whatsapp");
    }
  });
});
