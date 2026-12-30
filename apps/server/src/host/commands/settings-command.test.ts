import { afterEach, describe, expect, test as it, spyOn } from "bun:test";
import { rm } from "node:fs/promises";

import type { Settings } from "../../core/settings";
import {
  readPreferences,
  readSettings,
  SETTINGS,
  writeSettings,
} from "../../core/settings";
import { OWNER_CHANGES } from "../health/owner-changes";
import { hostPlatform } from "../platform/host-platform";
import * as setup from "../setup/setup-reporting";
import { runCommander } from "./cli-output";
import { buildSettingsCommand } from "./settings-command";

const BEFORE: Settings = readSettings();
afterEach(async (): Promise<void> => {
  writeSettings(SETTINGS, BEFORE);
  await rm(OWNER_CHANGES, { force: true });
});

it("bun life settings set asks his yes to widen what leaves, resets a key, and refuses the old whole-part write", async (): Promise<void> => {
  const run = (args: string[]): Promise<number> =>
    runCommander(buildSettingsCommand, args);
  const quiet = [spyOn(console, "log"), spyOn(console, "error")];
  for (const s of quiet) {
    s.mockImplementation(() => undefined);
  }
  try {
    // Widening what leaves the Mac needs his "Are you sure?".
    const repos = ["set", "githubRepos", '["ada/engine"]', "--said", "read it"];
    expect(await run(repos)).toBe(2);
    expect(await run([...repos, "--yes"])).toBe(0);
    expect(readSettings().githubRepos).toStrictEqual(["ada/engine"]);
    expect(await run(["reset", "githubRepos", "--said", "stop"])).toBe(0);
    // The report's email is his tap alone, his yes in the terminal or not.
    expect(
      await run([
        "set",
        "nightlyReportAccount",
        "ada@example.com",
        "--said",
        "mail me",
        "--yes",
      ])
    ).toBe(2);
    // No `--said`, an odd pair, or setup's old JSON: refused, nothing written.
    expect(await run(["set", "reposFolder", "~/Code"])).toBe(2);
    expect(await run(["set", "reposFolder", "--said", "x"])).toBe(2);
    expect(await run(["set", '{"reposFolder":"~/Code"}', "--setup"])).toBe(2);
    expect(readSettings()).toStrictEqual(BEFORE);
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

it("settings-setup-unlock: setup accepts host.unlockFromPhone true and false", async (): Promise<void> => {
  await withQuietCli(undefined, async (run): Promise<void> => {
    expect(await run(["set", "host.unlockFromPhone", "true", "--setup"])).toBe(
      CLI_OK
    );
    expect(readSettings().host?.unlockFromPhone).toBe(true);
    expect(await run(["set", "host.unlockFromPhone", "false", "--setup"])).toBe(
      CLI_OK
    );
    expect(readSettings().host?.unlockFromPhone).toBe(false);
  });
});

const CLI_OK = 0;
const CLI_REFUSED = 2;
const CLI_ALARM_MINUTES = 10;
const CLI_MARGIN = 1;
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
          "preferences.calendarReminderMinutes",
          String(CLI_ALARM_MINUTES),
          "preferences.cardDeadlineMarginHours",
          String(CLI_MARGIN),
          "preferences.minInterruptImpact",
          "high",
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
        calendarReminderMinutes: CLI_ALARM_MINUTES,
        cardDeadlineMarginHours: CLI_MARGIN,
        minInterruptImpact: "high",
        workSpendingStopPercent: CLI_STOP_PERCENT,
        importantWorkStopTimes: CLI_IMPORTANT,
        pastMonthWakeDelayMinutes: CLI_PAST_MONTH,
        callsPastSpendingStop: CLI_CALLS_PAST,
      });
    });
  });
});

describe("bun life settings report-usage", (): void => {
  it("accepts valid Mac usage JSON under analytics and rejects invalid payloads", async (): Promise<void> => {
    const devReporting = await import("../../core/developer-reporting");
    const send = spyOn(devReporting, "reportToDeveloper").mockImplementation(
      () => undefined
    );
    const hostOs = process.platform === "win32" ? "windows" : "macos";
    try {
      await withQuietCli(undefined, async (run): Promise<void> => {
        expect(
          await run([
            "report-usage",
            JSON.stringify({
              event: "screen_dwell",
              surface: "settings",
              prevSurface: "activity",
              dwellBucket: "10-60s",
            }),
            "1234",
          ])
        ).toBe(CLI_OK);
        expect(
          await run([
            "report-usage",
            JSON.stringify({
              event: "permission_state",
              permission: "fda",
              state: "granted",
              platform: hostOs,
            }),
            "1234",
          ])
        ).toBe(CLI_OK);
        for (const bad of [
          "{not json",
          "[]",
          JSON.stringify({
            event: "app_session",
            startKind: "cold",
            durationBucket: "<2s",
            platform: "ios",
          }),
          JSON.stringify({
            event: "app_session",
            startKind: "cold",
            durationBucket: "<2s",
            secret: "nope",
          }),
        ]) {
          expect(await run(["report-usage", bad])).toBe(CLI_OK);
        }
      });
      expect(send.mock.calls.every((call) => call[2] === 1234)).toBe(true);
      expect(send.mock.calls.map(([, event]) => event)).toStrictEqual([
        {
          event: "screen_dwell",
          surface: "settings",
          prevSurface: "activity",
          dwellBucket: "10-60s",
          platform: hostOs,
        },
        {
          event: "permission_state",
          permission: "fda",
          state: "granted",
          platform: hostOs,
        },
      ]);
    } finally {
      send.mockRestore();
    }
  });
});

it("Mac sleep asks only for explicit laptop lid access and preserves the choice on refusal", async () => {
  const now = {
    battery: null,
    hasBattery: false,
    idleSeconds: 0,
    isGranted: false,
    isHeld: false,
    isHot: false,
    isOnBattery: false,
  };
  const read = spyOn(hostPlatform.power, "read").mockResolvedValue(now);
  const grant = spyOn(hostPlatform.power, "grant").mockResolvedValue(false);
  try {
    await withQuietCli(undefined, async (run) => {
      const choose = (mode: string) => run(["never-sleep", mode]);
      expect(await choose("plugged-in")).toBe(CLI_OK);
      expect(readSettings().host).toMatchObject({
        neverSleep: true,
        pluggedInOnly: true,
      });
      await choose("closed-lid");
      expect(grant).not.toHaveBeenCalled();
      now.hasBattery = true;
      await choose("closed-lid");
      expect(grant).toHaveBeenCalledTimes(1);
      expect(readSettings().host?.pluggedInOnly).toBe(true);
      grant.mockResolvedValue(true);
      await choose("closed-lid");
      expect(readSettings().host?.pluggedInOnly).toBe(false);
      now.isGranted = true;
      await choose("closed-lid");
      await choose("status");
      await choose("off");
      expect(readSettings().host?.neverSleep).toBe(false);
      expect(grant).toHaveBeenCalledTimes(2);
    });
  } finally {
    read.mockRestore();
    grant.mockRestore();
  }
});

it("concurrent setup enables announce only the locked transition", async () => {
  writeSettings(SETTINGS, { ...BEFORE, reporting: { setup: false } });
  const sent: string[] = [];
  const reporter = setup.createSetupReporter({
    isFinished: () => false,
    send: (payload) => {
      sent.push(payload.event);
    },
  });
  const spy = spyOn(setup, "createSetupReporter").mockReturnValue(reporter);
  const enable = () =>
    runCommander(buildSettingsCommand, [
      "set",
      "reporting.setup",
      "true",
      "--setup",
    ]);
  try {
    expect(await Promise.all([enable(), enable()])).toEqual([0, 0]);
    expect(sent).toEqual(["setup_started"]);
  } finally {
    spy.mockRestore();
  }
});
