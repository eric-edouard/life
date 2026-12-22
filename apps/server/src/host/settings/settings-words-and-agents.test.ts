import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";

import { rowsOf } from "../../core/jsonl";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { Settings } from "../../core/settings";
import {
  readPreferences,
  readSettings,
  SETTINGS,
  writeSettings,
} from "../../core/settings";
import { OwnerChange } from "../../records/owner-change";
import { SETTING_DEFINITIONS } from "../../wire/settings/setting-definitions";
import { OWNER_CHANGES } from "../health/owner-changes";
import { changeSetting } from "./settings-gate";

const BEFORE: Settings = readSettings();
const ASK_DAYS = 7;
const AUTO_ADD_DAILY = 5;
const REMINDER_MINUTES = 10;
const PROMISE_WAIT_HOURS = 8;
const URGENT_HOURS = 6;
const WAKE_SETTLE_SECONDS = 30;
const CARD_MAX_HOLD_HOURS = 8;
const CARD_NOT_NOW_HOURS = 2;
const CARD_MARGIN_HOURS = 1;
const EVENT_GAP_MINUTES = 4;
const STOP_PERCENT = 4;
const IMPORTANT_TIMES = 2;
const PAST_MONTH_MINUTES = 30;
const CALLS_PAST = 3;

const lastChange = (): OwnerChange | undefined =>
  rowsOf(OWNER_CHANGES, OwnerChange).at(-1);

const withCleanSettings = async (fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
  } finally {
    writeSettings(SETTINGS, BEFORE);
    await rm(OWNER_CHANGES, { force: true });
  }
};

describe("retired phone setting rule", (): void => {
  it("retires the phone setting rule and allows messaging signals by words", async (): Promise<void> => {
    await withCleanSettings(async (): Promise<void> => {
      const hasPhoneRule: boolean = SETTING_DEFINITIONS.some((def) =>
        def.rules.some((rule: string) => rule === "phone")
      );
      expect(hasPhoneRule).toBe(false);

      await changeSetting(
        [{ key: "messaging.readReceipts", value: { whatsapp: true } }],
        "turn on WhatsApp read receipts",
        "spoken"
      );
      await changeSetting(
        [{ key: "messaging.typing", value: { whatsapp: true } }],
        "show typing on WhatsApp",
        "agent"
      );
      expect(readSettings().messaging).toStrictEqual({
        agentReplies: false,
        readReceipts: { whatsapp: true },
        typing: { whatsapp: true },
      });
    });
  });

  it("keeps leaves confirmation on messaging.agentReplies when widening, not when narrowing", async (): Promise<void> => {
    await withCleanSettings(async (): Promise<void> => {
      await expect(
        changeSetting(
          [{ key: "messaging.agentReplies", value: true }],
          "draft my replies",
          "spoken"
        )
      ).rejects.toThrow("typed words");
      await expect(
        changeSetting(
          [{ key: "messaging.agentReplies", value: true }],
          "draft my replies",
          "typed"
        )
      ).rejects.toThrow('"Are you sure?"');
      await changeSetting(
        [{ key: "messaging.agentReplies", value: true }],
        "draft my replies",
        "terminal",
        { by: "yes-flag" }
      );
      expect(readSettings().messaging.agentReplies).toBe(true);
      await changeSetting(
        [{ key: "messaging.agentReplies", value: false }],
        "stop drafting replies",
        "typed"
      );
      expect(readSettings().messaging.agentReplies).toBe(false);
    });
  });
});

describe("typed-only settings through an agent", (): void => {
  it("refuses an agent's change, even one that narrows what leaves", async (): Promise<void> => {
    await withCleanSettings(async (): Promise<void> => {
      // An agent can't show he typed it, even to narrow what leaves.
      await expect(
        changeSetting(
          [{ key: "messaging.agentReplies", value: false }],
          "stop drafting replies",
          "agent"
        )
      ).rejects.toThrow("typed words");
      expect(readSettings()).toStrictEqual(BEFORE);
    });
  });
});

describe("pacing preferences through settings gate", (): void => {
  it("changes and resets every pacing preference by words and records each change", async (): Promise<void> => {
    await withCleanSettings(async (): Promise<void> => {
      const every: readonly [string, unknown, "spoken" | "typed" | "agent"][] =
        [
          ["preferences.askWithinDays", ASK_DAYS, "spoken"],
          ["preferences.autoAddDaily", AUTO_ADD_DAILY, "typed"],
          ["preferences.calendarReminderMinutes", REMINDER_MINUTES, "agent"],
          ["preferences.cardDeadlineMarginHours", CARD_MARGIN_HOURS, "typed"],
          ["preferences.cardMaxHoldHours", CARD_MAX_HOLD_HOURS, "spoken"],
          ["preferences.notNowHoldHours", CARD_NOT_NOW_HOURS, "agent"],
          ["preferences.eventWakeGapMinutes", EVENT_GAP_MINUTES, "typed"],
          ["preferences.minInterruptImpact", "high", "spoken"],
          ["preferences.ownPromiseWaitHours", PROMISE_WAIT_HOURS, "typed"],
          ["preferences.urgentWithinHours", URGENT_HOURS, "agent"],
          ["preferences.wakeSettleSeconds", WAKE_SETTLE_SECONDS, "agent"],
          ["preferences.workSpendingStopPercent", STOP_PERCENT, "typed"],
          ["preferences.importantWorkStopTimes", IMPORTANT_TIMES, "spoken"],
          [
            "preferences.pastMonthWakeDelayMinutes",
            PAST_MONTH_MINUTES,
            "agent",
          ],
          ["preferences.callsPastSpendingStop", CALLS_PAST, "typed"],
        ];
      // In order: each records its own owner change.
      await Array.fromAsync(every, async ([key, value, from]) => {
        await changeSetting([{ key, value }], `change ${key}`, from);
        expect(lastChange()).toMatchObject({
          act: "setting",
          allowedBy: `change ${key}`,
          from,
          ref: key,
        });
      });
      expect(readPreferences()).toStrictEqual({
        askWithinDays: ASK_DAYS,
        autoAddDaily: AUTO_ADD_DAILY,
        calendarReminderMinutes: REMINDER_MINUTES,
        cardDeadlineMarginHours: CARD_MARGIN_HOURS,
        cardMaxHoldHours: CARD_MAX_HOLD_HOURS,
        notNowHoldHours: CARD_NOT_NOW_HOURS,
        eventWakeGapMinutes: EVENT_GAP_MINUTES,
        minInterruptImpact: "high",
        ownPromiseWaitHours: PROMISE_WAIT_HOURS,
        urgentWithinHours: URGENT_HOURS,
        wakeSettleSeconds: WAKE_SETTLE_SECONDS,
        workSpendingStopPercent: STOP_PERCENT,
        importantWorkStopTimes: IMPORTANT_TIMES,
        pastMonthWakeDelayMinutes: PAST_MONTH_MINUTES,
        callsPastSpendingStop: CALLS_PAST,
      });
      await changeSetting(
        every.map(([key]) => ({ key, value: undefined })),
        "reset all pacing preferences",
        "agent"
      );
      expect(readPreferences()).toStrictEqual(PREFERENCE_DEFAULTS);
    });
  });
});
