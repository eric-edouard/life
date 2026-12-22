import { afterEach, describe, expect, test as it, spyOn } from "bun:test";
import { rm } from "node:fs/promises";

import type { Settings } from "../../core/settings";
import {
  readPreferences,
  readSettings,
  SETTINGS,
  writeSettings,
} from "../../core/settings";
import { OWNER_CHANGES } from "../settings/owner-changes";
import { runCommander } from "./cli-output";
import { buildSettingsCommand } from "./settings-command";

const BEFORE: Settings = readSettings();
afterEach(async (): Promise<void> => {
  writeSettings(SETTINGS, BEFORE);
  await rm(OWNER_CHANGES, { force: true });
});

it("bun life settings set writes its pairs together (mail's two addresses), resets a key, and refuses the old whole-part write", async (): Promise<void> => {
  const run = (args: string[]): Promise<number> =>
    runCommander(buildSettingsCommand, args);
  const quiet = [spyOn(console, "log"), spyOn(console, "error")];
  for (const s of quiet) {
    s.mockImplementation(() => undefined);
  }
  try {
    const mail = [
      "set",
      "mail",
      JSON.stringify({ from: "life@example.com", to: "ada@example.com" }),
    ];
    // Widening what leaves the Mac needs his "Are you sure?".
    expect(await run([...mail, "--said", "mail me"])).toBe(2);
    expect(await run([...mail, "--said", "mail me", "--yes"])).toBe(0);
    expect(readSettings().mail).toStrictEqual({
      from: "life@example.com",
      to: "ada@example.com",
    });
    // Disabling mail (`disable` rule) also needs his "Are you sure?".
    expect(await run(["reset", "mail", "--said", "no mail"])).toBe(2);
    expect(await run(["reset", "mail", "--said", "no mail", "--yes"])).toBe(0);
    expect(readSettings().mail).toBeUndefined();
    // No `--said`, an odd pair, or setup's old JSON: refused, nothing written.
    expect(await run(["set", "reposFolder", "~/Code"])).toBe(2);
    expect(await run(["set", "reposFolder", "--said", "x"])).toBe(2);
    expect(await run(["set", '{"reposFolder":"~/Code"}', "--setup"])).toBe(2);
    const { mail: _, ...rest } = BEFORE;
    expect(readSettings()).toStrictEqual(rest);
  } finally {
    for (const s of quiet) {
      s.mockRestore();
    }
  }
});

it("settings-setup-allowlist: setup refuses ordinary keys before changing any pair", async (): Promise<void> => {
  const run = (args: string[]): Promise<number> =>
    runCommander(buildSettingsCommand, args);
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    expect(await run(["set", "connector", "false", "--setup"])).toBe(2);
    expect(
      await run(["set", "sources", "[]", "connector", "false", "--setup"])
    ).toBe(2);
    expect(readSettings()).toStrictEqual(BEFORE);
  } finally {
    quiet.mockRestore();
  }
});

const CLI_OK = 0;
const CLI_REFUSED = 2;
const CLI_ASK_DAYS = 5;
const CLI_AUTO_ADD = 6;
const CLI_ALARM_MINUTES = 10;
const CLI_PROMISE_HOURS = 12;
const CLI_URGENT_HOURS = 6;
const CLI_WAKE_SETTLE = 30;
const CLI_MAX_HOLD = 8;
const CLI_NOT_NOW = 2;
const CLI_MARGIN = 1;
const CLI_EVENT_GAP = 4;
const CLI_STOP_PERCENT = 4;
const CLI_IMPORTANT = 2;
const CLI_PAST_MONTH = 30;
const CLI_CALLS_PAST = 3;

const withQuietCli = async <T>(
  agent: string | undefined,
  fn: (run: (args: string[]) => Promise<number>) => Promise<T>
): Promise<T> => {
  const run = (args: string[]): Promise<number> =>
    runCommander(buildSettingsCommand, args);
  const logSpy = spyOn(console, "log").mockImplementation(() => undefined);
  const errSpy = spyOn(console, "error").mockImplementation(() => undefined);
  const writeSpy = spyOn(process.stderr, "write").mockImplementation(
    () => true
  );
  const prevAgent = Bun.env.LIFE_AGENT_SERVICE_AGENT;
  Bun.env.LIFE_AGENT_SERVICE_AGENT = agent ?? "";
  try {
    return await fn(run);
  } finally {
    Bun.env.LIFE_AGENT_SERVICE_AGENT = prevAgent ?? "";
    logSpy.mockRestore();
    errSpy.mockRestore();
    writeSpy.mockRestore();
  }
};

it("settings-cli-haptics: phone.haptics is on until his words turn it off, and reset turns it back on", async (): Promise<void> => {
  await withQuietCli(undefined, async (run): Promise<void> => {
    const off = ["set", "phone.haptics", "false", "--said", "no haptics"];
    expect(await run(off)).toBe(CLI_OK);
    expect(readSettings().phone?.haptics).toBe(false);
    expect(await run(["set", "phone.haptics", "soft", "--said", "x"])).toBe(
      CLI_REFUSED
    );
    expect(readSettings().phone?.haptics).toBe(false);
    expect(await run(["reset", "phone.haptics", "--said", "back"])).toBe(
      CLI_OK
    );
    expect(readSettings().phone?.haptics).toBeUndefined();
  });
});

describe("bun life settings messaging", (): void => {
  it("settings-cli-messaging: accepts messaging switches and confirmed Draft my replies from owner terminal", async (): Promise<void> => {
    await withQuietCli(undefined, async (run): Promise<void> => {
      expect(
        await run([
          "set",
          "messaging.readReceipts",
          '{"whatsapp":true}',
          "messaging.typing",
          '{"whatsapp":true}',
          "--said",
          "turn on WhatsApp signals",
        ])
      ).toBe(CLI_OK);
      expect(readSettings().messaging.readReceipts).toStrictEqual({
        whatsapp: true,
      });
      expect(readSettings().messaging.typing).toStrictEqual({ whatsapp: true });
      expect(
        await run([
          "set",
          "messaging.agentReplies",
          "true",
          "--said",
          "draft my replies",
        ])
      ).toBe(CLI_REFUSED);
      expect(
        await run([
          "set",
          "messaging.agentReplies",
          "true",
          "--said",
          "draft my replies",
          "--yes",
        ])
      ).toBe(CLI_OK);
      expect(readSettings().messaging.agentReplies).toBe(true);
    });
  });
});

describe("bun life settings pacing", (): void => {
  it("settings-cli-pacing: accepts every pacing preference from owner terminal", async (): Promise<void> => {
    await withQuietCli(undefined, async (run): Promise<void> => {
      expect(
        await run([
          "set",
          "preferences.askWithinDays",
          String(CLI_ASK_DAYS),
          "preferences.autoAddDaily",
          String(CLI_AUTO_ADD),
          "preferences.calendarReminderMinutes",
          String(CLI_ALARM_MINUTES),
          "preferences.cardDeadlineMarginHours",
          String(CLI_MARGIN),
          "preferences.cardMaxHoldHours",
          String(CLI_MAX_HOLD),
          "preferences.notNowHoldHours",
          String(CLI_NOT_NOW),
          "preferences.eventWakeGapMinutes",
          String(CLI_EVENT_GAP),
          "preferences.minInterruptImpact",
          "high",
          "preferences.ownPromiseWaitHours",
          String(CLI_PROMISE_HOURS),
          "preferences.urgentWithinHours",
          String(CLI_URGENT_HOURS),
          "preferences.wakeSettleSeconds",
          String(CLI_WAKE_SETTLE),
          "preferences.workSpendingStopPercent",
          String(CLI_STOP_PERCENT),
          "preferences.importantWorkStopTimes",
          String(CLI_IMPORTANT),
          "preferences.pastMonthWakeDelayMinutes",
          String(CLI_PAST_MONTH),
          "preferences.callsPastSpendingStop",
          String(CLI_CALLS_PAST),
          "--said",
          "update every pacing preference",
        ])
      ).toBe(CLI_OK);
      expect(readPreferences()).toStrictEqual({
        askWithinDays: CLI_ASK_DAYS,
        autoAddDaily: CLI_AUTO_ADD,
        calendarReminderMinutes: CLI_ALARM_MINUTES,
        cardDeadlineMarginHours: CLI_MARGIN,
        cardMaxHoldHours: CLI_MAX_HOLD,
        notNowHoldHours: CLI_NOT_NOW,
        eventWakeGapMinutes: CLI_EVENT_GAP,
        minInterruptImpact: "high",
        ownPromiseWaitHours: CLI_PROMISE_HOURS,
        urgentWithinHours: CLI_URGENT_HOURS,
        wakeSettleSeconds: CLI_WAKE_SETTLE,
        workSpendingStopPercent: CLI_STOP_PERCENT,
        importantWorkStopTimes: CLI_IMPORTANT,
        pastMonthWakeDelayMinutes: CLI_PAST_MONTH,
        callsPastSpendingStop: CLI_CALLS_PAST,
      });
    });
  });
});
