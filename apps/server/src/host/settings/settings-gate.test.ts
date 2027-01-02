import { afterEach, describe, expect, it, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";

import * as catalog from "../../agent-service-reads/agent-choices";
import * as gog from "../../core/gog";
import { rowsOf } from "../../core/jsonl";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { Settings } from "../../core/settings";
import {
  isAgentServiceOn,
  isBackupOn,
  isConnectorOn,
  migrateSettingsFile,
  readPreferences,
  readSettings,
  SETTINGS,
  Settings as SettingsSchema,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { TRUTH } from "../../memory/identity/read-truth";
import * as auth from "../../models/runtime-auth";
import type { OwnerChangeFrom } from "../../records/owner-change";
import { OwnerChange } from "../../records/owner-change";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { voiceServer } from "../../test-data/store-fixtures";
import { VOICE_SERVER_NOT_READY } from "../../voice-server/voice-server-call";
import type {
  MacStep,
  MacStepStatus,
} from "../../wire/settings/mac-step-catalog";
import {
  changeRulesOf,
  settingDefinitionOf,
} from "../../wire/settings/setting-definitions";
import { connectorAddressOf } from "../connector/connector-http";
import { OWNER_CHANGES } from "../health/owner-changes";
import { effectiveVoiceTranscriberOf } from "../platform/computer";
import { hostPlatform } from "../platform/host-platform";
import * as neverSleep from "../platform/never-sleep";
import * as unlockMac from "../platform/unlock-mac";
import * as voice from "../processes/voice";
import { retryFailedSpeech } from "../processes/voice-recognition";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { readSettingsView } from "../setup/settings-view";
import { clearDisplayProbes } from "./display-probes";
import {
  changeSetting,
  reportSettingToggle,
  resetSettingToggleWindow,
} from "./settings-gate";

const BEFORE: Settings = readSettings();
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const NOT_DONE = /^Not done:/u;
afterEach(() => {
  writeSettings(SETTINGS, BEFORE);
});

const noSteps = () => Promise.resolve(new Map<string, MacStepStatus>());
const set = (key: string, value: unknown) =>
  changeSetting([{ key, value }], "test", "typed", { by: "tap" });
const lastChange = () => rowsOf(OWNER_CHANGES, OwnerChange).at(-1);

test("his monthly amount is set through the gate, every other part kept; zero, an unknown key and an empty change are refused", async (): Promise<void> => {
  expect(await set("budget.monthlyUsd", 40)).toStrictEqual([
    { default: null, key: "budget.monthlyUsd", value: 40 },
  ]);
  const { budget, ...rest } = readSettings();
  expect(budget).toStrictEqual({ monthlyUsd: 40 });
  expect(rest).toStrictEqual(BEFORE);
  await expect(set("budget.monthlyUsd", 0)).rejects.toThrow("Not done");
  // The halo is gone, and a key off the list is refused naming its section's keys.
  await expect(set("aura", {})).rejects.toThrow("no setting `aura`");
  await expect(set("budget.dailyUsd", 3)).rejects.toThrow("budget.monthlyUsd");
  await expect(changeSetting([], "test", "tap")).rejects.toThrow("Not done");
  // Reset: the key leaves, and so does its emptied part.
  await set("budget.monthlyUsd", null);
  expect(readSettings()).toStrictEqual(BEFORE);
});

test("a preference is set over its default, the owner change saying what it was and from where; `null` puts the default back without writing it", async (): Promise<void> => {
  await changeSetting(
    [{ key: "preferences.calendarReminderMinutes", value: 5 }],
    "remind me five minutes before",
    "spoken"
  );
  expect(readPreferences().calendarReminderMinutes).toBe(5);
  expect(lastChange()).toMatchObject({
    allowedBy: "remind me five minutes before",
    from: "spoken",
    ref: "preferences.calendarReminderMinutes",
    what: "preferences.calendarReminderMinutes set to 5 (was 30)",
  });
  await set("preferences.cardDeadlineMarginHours", 0);
  expect(readSettings().preferences).toStrictEqual({
    calendarReminderMinutes: 5,
    cardDeadlineMarginHours: 0,
  });
  await changeSetting(
    [
      { key: "preferences.calendarReminderMinutes", value: null },
      { key: "preferences.cardDeadlineMarginHours", value: null },
    ],
    "test",
    "tap"
  );
  expect(rowsOf(OWNER_CHANGES, OwnerChange).at(-2)?.what).toBe(
    "preferences.calendarReminderMinutes reset to default 30 (was 5)"
  );
  // Defaults are never frozen into his file: no key left, no `preferences`.
  expect(readSettings()).toStrictEqual(BEFORE);
  expect(readPreferences()).toStrictEqual(PREFERENCE_DEFAULTS);
  await expect(
    set("preferences.calendarReminderMinutes", 1441)
  ).rejects.toThrow("Not done");
});

test("a `confirm` setting needs his yes; a `leaves` one is typed only, and needs his yes when it widens what leaves but not when it narrows", async (): Promise<void> => {
  await expect(
    changeSetting([{ key: "backfillFrom", value: "2021-03-04" }], "t", "typed")
  ).rejects.toThrow('"Are you sure?"');
  await set("backfillFrom", "2021-03-04");
  expect(readSettings().backfillFrom).toBe("2021-03-04");
  await expect(set("backfillFrom", "2021-02-30")).rejects.toThrow("Not done");
  const { sources } = BEFORE;
  // Spoken words never change what leaves, even narrowing it.
  await expect(
    changeSetting([{ key: "sources", value: sources.slice(1) }], "t", "spoken")
  ).rejects.toThrow("typed words");
  // A source off narrows: no yes needed. One on widens: refused without it.
  await changeSetting(
    [{ key: "sources", value: sources.slice(1) }],
    "t",
    "typed"
  );
  expect(readSettings().sources).toStrictEqual(sources.slice(1));
  await expect(
    changeSetting([{ key: "sources", value: sources }], "t", "typed")
  ).rejects.toThrow('"Are you sure?"');
  await expect(
    changeSetting([{ key: "engine", value: "codex" }], "t", "tap")
  ).rejects.toThrow('"Are you sure?"');
});

test("a switch keeps its part: the agent service off and on again, the connector off keeps its address, an add-on's part goes with it", async (): Promise<void> => {
  await set("agentService", true);
  expect(readSettings().agentService).toStrictEqual({});
  await set("agentService.defaultSelection", {
    instanceId: "codex",
    model: "made-up-model",
  });
  await set("agentService.defaultSelection", null);
  // The agent service stays on with nothing else set.
  expect(readSettings().agentService).toStrictEqual({});
  await set("agentService", false);
  expect(readSettings().agentService).toMatchObject({ off: true });
  await set("connector", false);
  expect(readSettings().connector).toStrictEqual({
    ...BEFORE.connector,
    off: true,
  });
  await set("connector", true);
  expect(readSettings().connector).toStrictEqual(BEFORE.connector ?? {});
  await set("personal.aboutMe", true);
  expect(readSettings().personal).toStrictEqual({ aboutMe: {} });
  await set("personal.aboutMe", false);
  expect(readSettings().personal).toBeUndefined();
});

test("settings-read-no-live-status: every setting has its words, value and default, by section", async (): Promise<void> => {
  await set("budget.monthlyUsd", 25);
  // This assertion checks fields; live integration checks are covered by mac-steps.test.ts.
  const { sections, settings } = await readSettingsView(
    { section: "ai" },
    noSteps
  );
  expect(sections.map((s) => s.title)).toStrictEqual(["AI"]);
  expect(settings.find((s) => s.key === "budget.monthlyUsd")).toMatchObject({
    default: null,
    isChanged: true,
    label: "Monthly limit",
    value: 25,
  });
  expect(settings.find((s) => s.key === "memoryLanguage")).toMatchObject({
    isChanged: false,
    value: "English",
  });
  await expect(readSettingsView({ key: "aura" })).rejects.toThrow("no setting");
  // The whole read, as his phone decodes it (Kit's tests read this fixture); no voice server here, so voice's settings
  // are unknown, never changed, and the Mac steps' statuses are pinned steady (optional power and unlock settled).
  const odd: Record<string, MacStepStatus> = {
    ai: "waiting",
    backup: "broken",
    power: "done",
    unlock: "done",
  };
  const steady = (steps: MacStep[] = []) =>
    Promise.resolve(new Map(steps.map(({ id }) => [id, odd[id] ?? "needed"])));
  const messaging = await readSettingsView({ section: "messaging" }, (steps) =>
    steady(steps?.filter((s) => s.id !== "network:line"))
  );
  const ids = messaging.macSteps?.map((s) => s.id);
  expect(ids).not.toContain("network:line");
  expect(ids).toContain("network:telegram");
  // Never sleep's live line pinned too: a laptop on power, held; and Unlock from iPhone installed, the Mac unlocked.
  const whole = await readSettingsView({}, steady, undefined, () =>
    Promise.resolve({
      hostPower: { battery: 80, isHeld: true, isOnBattery: false, state: "on" },
      hostUnlock: {
        isLocked: false,
      },
    })
  );
  // The tests' connector has a web address: the read names where an assistant adds Life.
  expect(whole.connectorAddress).toBe("https://life.example.test/mcp");
  expect(
    whole.settings.filter(
      (s) => s.key === "transcription" || s.key === "vocabulary"
    )
  ).toMatchObject([
    { isChanged: false, value: null },
    { isChanged: false, value: null },
  ]);
  // Its version is the tool's digest of the answer (`versioned`): pinned here, as `read_instructions`' is.
  expectWire("read_settings", { ...whole, version: "0123456789abcdef" }, true);
});

test("connector-address-only-when-reachable: an assistant's address is the connector's /mcp on a tunnel or web address, never this Mac's loopback, none while off", (): void => {
  expect(connectorAddressOf("https://mac.tail0.ts.net")).toStrictEqual({
    connectorAddress: "https://mac.tail0.ts.net/mcp",
  });
  expect(connectorAddressOf("http://127.0.0.1:46200")).toStrictEqual({});
  expect(connectorAddressOf("http://localhost:46200")).toStrictEqual({});
  expect(connectorAddressOf(undefined)).toStrictEqual({});
});

test("settings-union-value-takes-each-shape: a setting whose value is one of several shapes takes each (the to-do list's Google account); a url or a date is drawn as text or a date", async (): Promise<void> => {
  await set("todoList", { account: "ada@example.com", backend: "google" });
  expect(readSettings().todoList).toStrictEqual({
    account: "ada@example.com",
    backend: "google",
  });
  const { settings: shown } = await readSettingsView({ section: "developer" });
  expect(shown.find((s) => s.key === "voice.url")?.control.kind).toBe("text");
  const [from] = (await readSettingsView({ key: "backfillFrom" })).settings;
  expect(from?.control.kind).toBe("date");
});

test("settings-reset-widening-needs-yes: a reset that widens what leaves needs his yes (the engine back to Claude), one that turns off needs none; an email list is drawn as a list", async (): Promise<void> => {
  const typed = (key: string, value: unknown) =>
    changeSetting([{ key, value }], "t", "typed");
  await set("engine", "openrouter");
  await expect(typed("engine", null)).rejects.toThrow('"Are you sure?"');
  await set("engine", null);
  expect(readSettings().engine).toBeUndefined();
  // Already its default: nothing widens.
  await typed("engine", null);
  await set("pastCalendar", { account: "ada@example.com", calendar: "Life" });
  await typed("pastCalendar", null);
  expect(readSettings().pastCalendar).toBeUndefined();
  await set("todoList", { account: "ada@example.com", backend: "google" });
  await expect(typed("todoList", null)).rejects.toThrow('"Are you sure?"');
  await set("todoList", null);
  expect(readSettings().todoList).toBeUndefined();
  const [senders] = (await readSettingsView({ key: "agentReportSenders" }))
    .settings;
  expect(senders?.control.kind).toBe("list");
});

test("destructiveSettingChangesConfirm: service-disable settings including connector-origin-disable-confirms expand disable into confirm when turning off, never when turning back on", (): void => {
  const keys = [
    "backup",
    "connector",
    "connector.origin",
    "agentService",
    "transcription",
    "todoList",
    "autoAdd",
    "voice.speakers",
  ];
  for (const key of keys) {
    const def = settingDefinitionOf(key);
    expect(def?.rules, key).toContain("disable");
    if (!def) {
      continue;
    }
    let active: unknown = true;
    if (key === "todoList") {
      active = { backend: "reminders" };
    }
    if (key === "connector.origin") {
      active = "https://life.example.test";
    }
    const off = key === "todoList" || key === "connector.origin" ? null : false;
    expect(changeRulesOf(def, active, off).has("confirm"), `${key} off`).toBe(
      true
    );
    expect(
      changeRulesOf(def, active, "off").has("confirm"),
      `${key} "off"`
    ).toBe(true);
    expect(
      changeRulesOf(def, off, off).has("confirm"),
      `${key} already off`
    ).toBe(def.rules.includes("confirm"));
  }
  const agentService = settingDefinitionOf("agentService");
  if (!agentService) {
    throw new Error("Missing agent service setting");
  }
  expect(changeRulesOf(agentService, false, true).has("confirm")).toBe(false);
  expect(changeRulesOf(agentService, true, null).has("confirm")).toBe(true);
  const speakers = settingDefinitionOf("voice.speakers");
  if (!speakers) {
    throw new Error("Missing speakers setting");
  }
  expect(changeRulesOf(speakers, false, true).has("confirm")).toBe(false);
  expect(changeRulesOf(speakers, true, false).has("confirm")).toBe(true);
  // Sending the Hey Life clip to MAI asks "Are you sure?"; bringing it back to the Mac doesn't.
  const heyLife = settingDefinitionOf("voice.heyLifeTranscriber");
  if (!heyLife) {
    throw new Error("Missing Hey Life transcriber setting");
  }
  expect(changeRulesOf(heyLife, "local", "mai").has("confirm")).toBe(true);
  expect(changeRulesOf(heyLife, "mai", "local").has("confirm")).toBe(false);
  expect(changeRulesOf(heyLife, "mai", null).has("confirm")).toBe(false);
});

test("the auto-add permission is a setting kept in the ledger: off by default, on and off again through the gate, refused while the to-do list is off", async (): Promise<void> => {
  const autoAdd = async () =>
    (await readSettingsView({ key: "autoAdd" })).settings[0];
  expect(await autoAdd()).toMatchObject({
    default: false,
    isChanged: false,
    value: false,
  });
  await changeSetting(
    [{ key: "autoAdd", value: true }],
    "add what I mention",
    "spoken"
  );
  expect(await autoAdd()).toMatchObject({ isChanged: true, value: true });
  await set("autoAdd", null);
  expect((await autoAdd())?.value).toBe(false);
  expect(lastChange()?.what).toBe("autoAdd reset to default false (was true)");
  await set("todoList", null);
  await expect(set("autoAdd", true)).rejects.toThrow("Not done");
});

test("voice's settings go to the voice server first, settings.json after; a voice server that refuses changes nothing", async (): Promise<void> => {
  let switches: Record<string, unknown> = {
    ai: false,
    engine: "claude",
    openAppAfterMinutes: 15,
    transcriber: "mai",
    transcription: true,
  };
  let terms: string[] = [];
  const server = voiceServer({
    "/switches": (body) => {
      if (typeof body === "object" && body !== null) {
        switches = { ...switches, ...body };
      }
      return switches;
    },
    "/vocabulary": (body) => {
      if (
        typeof body === "object" &&
        body !== null &&
        "terms" in body &&
        Array.isArray(body.terms)
      ) {
        terms = body.terms.filter((t): t is string => typeof t === "string");
      }
      return { terms };
    },
  });
  try {
    await set("openAppAfterMinutes", 30);
    await set("vocabulary", ["Lumio"]);
    await set("voice.transcriber", "local");
    expect([
      switches.openAppAfterMinutes,
      switches.transcriber,
      terms,
    ]).toStrictEqual([30, "local", ["Lumio"]]);
    expect(readSettings().voice?.transcriber).toBe("local");
    expect(lastChange()?.what).toBe(
      'voice.transcriber set to "local" (was not set)'
    );
    const view = await readSettingsView({ key: "vocabulary" });
    expect(view.settings[0]?.value).toStrictEqual(["Lumio"]);
    // `engine` follows to voice when voice runs it.
    await set("engine", "codex");
    expect(switches.engine).toBe("codex");
    // A voice setting reaches the switch its key ends with.
    await set("voice.heyLife", true);
    expect(switches.heyLife).toBe(true);
    // His Hey Life transcriber reaches its switch and settings.json (the host's grant reads it there).
    const prevKey = Bun.env.OPENROUTER_API_KEY;
    Bun.env.OPENROUTER_API_KEY = "sk-or-test";
    try {
      await set("voice.heyLifeTranscriber", "mai");
    } finally {
      Bun.env.OPENROUTER_API_KEY = prevKey;
    }
    expect([
      switches.heyLifeTranscriber,
      readSettings().voice?.heyLifeTranscriber,
    ]).toStrictEqual(["mai", "mai"]);
  } finally {
    server.close();
  }
  // No voice server: the choice is refused whole, settings.json untouched.
  const now = readSettings();
  const prevKey = Bun.env.OPENROUTER_API_KEY;
  Bun.env.OPENROUTER_API_KEY = "sk-or-test";
  try {
    await expect(set("voice.transcriber", "mai")).rejects.toThrow(
      `Not done: ${VOICE_SERVER_NOT_READY}`
    );
    expect(readSettings()).toStrictEqual(now);
  } finally {
    Bun.env.OPENROUTER_API_KEY = prevKey;
  }
});

test("photos-source-sets-describe-photos-in-verb: adding Photos starts its describing today, once; setup writes no default itself (#2566)", async (): Promise<void> => {
  const before = readSettings().sources.filter((s) => s !== "photos");
  await changeSetting(
    [{ key: "sources", value: [...before, "photos"] }],
    "setup",
    "setup",
    { by: "tap" }
  );
  const from = readSettings().describePhotos?.from;
  expect(from).toMatch(DAY);
  expect(lastChange()?.ref).toBe("describePhotos.from");
  // Taken off and on again: the day already set stays.
  await set("sources", before);
  await set("describePhotos.from", "2026-01-02");
  await set("sources", [...before, "photos"]);
  expect(readSettings().describePhotos?.from).toBe("2026-01-02");
});

test("readSettingsView omits macStep when the step is absent on this platform", async (): Promise<void> => {
  const { settings } = await readSettingsView(
    { key: "connector.origin" },
    noSteps
  );
  const first = settings[0];
  expect(first?.key).toBe("connector.origin");
  expect(
    first !== undefined && "macStep" in first ? first.macStep : undefined
  ).toBeUndefined();
});

test("settings-single-read: readSettingsView reads settings.json once per call and scopes profile to its section", async (): Promise<void> => {
  const reads = spyOn(fs, "readFileSync");
  try {
    const whole = await readSettingsView({}, noSteps);
    const settingsReads = reads.mock.calls.filter(([p]) => p === SETTINGS);
    expect(settingsReads.length).toBe(1);
    expect(whole.profile).toStrictEqual({
      about: "The owner, in tests.",
      called: "Test",
      goals: [{ number: 1, projects: [], text: "Be well." }],
      languages: [],
      mayKeep: null,
    });
  } finally {
    reads.mockRestore();
  }
  const profileOnly = await readSettingsView({ section: "profile" }, noSteps);
  expect(profileOnly.profile?.called).toBe("Test");
  const agentsOnly = await readSettingsView({ section: "agents" }, noSteps);
  expect(agentsOnly.profile).toBeUndefined();
});

test("settings-child-off-switch: child writes refuse while their switch is off", async (): Promise<void> => {
  await set("agentService", false);
  await expect(
    set("agentService.defaultSelection", {
      instanceId: "codex",
      model: "made-up-model",
    })
  ).rejects.toThrow("Not done: `agentService` is off");
  await expect(set("agentService.defaultSelection", null)).rejects.toThrow(
    "Not done: `agentService` is off"
  );
  expect(readSettings().agentService).toMatchObject({ off: true });

  await set("connector", false);
  await expect(set("connector.origin", "https://life.example")).rejects.toThrow(
    "Not done: `connector` is off"
  );
  expect(readSettings().connector).toStrictEqual({
    ...BEFORE.connector,
    off: true,
  });
});

test("nightly-report-by-email: only his tap turns it on, on an account that may send; every other door can only turn it off", async (): Promise<void> => {
  const address = "ada@example.com";
  const account = { address, scopes: [gog.GMAIL_SEND_SCOPE], valid: true };
  const held = spyOn(gog, "readGoogleAccountsAfresh");
  const on = (from: OwnerChangeFrom, value: unknown = address) =>
    changeSetting([{ key: "nightlyReportAccount", value }], "test", from, {
      by: "tap",
    });
  try {
    held.mockResolvedValue([account]);
    for (const from of [
      "agent",
      "card",
      "filter",
      "setup",
      "spoken",
      "terminal",
      "typed",
    ] as const) {
      await expect(on(from), from).rejects.toThrow(NOT_DONE);
    }
    expect(readSettings().nightlyReportAccount).toBeUndefined();
    // An account he doesn't hold here, one signed in without sending, and an answer Google never gave.
    await expect(on("tap", "bob@example.com")).rejects.toThrow("Sign in");
    held.mockResolvedValue([{ ...account, scopes: [gog.GMAIL_SCOPE] }]);
    await expect(on("tap")).rejects.toThrow("Sign in");
    held.mockResolvedValue(undefined);
    await expect(on("tap")).rejects.toThrow("couldn't be reached");
    // An old app's two addresses fit no setting.
    await expect(
      on("tap", { from: "life@example.com", to: address })
    ).rejects.toThrow(NOT_DONE);
    expect(readSettings().nightlyReportAccount).toBeUndefined();
    held.mockResolvedValue([account]);
    await on("tap");
    expect(readSettings().nightlyReportAccount).toBe(address);
    // Off asks Google nothing.
    held.mockResolvedValue(undefined);
    await on("terminal", null);
    expect(readSettings()).toStrictEqual(BEFORE);
  } finally {
    held.mockRestore();
  }
});

describe("settings-voice-legacy-normalize", (): void => {
  it("refuses legacy speech/scribe at runtime (handled by one-time migration) and resolves effective transcribers", (): void => {
    expect(
      SettingsSchema.safeParse({ voice: { transcriber: "speech" } }).success
    ).toBe(false);
    expect(
      SettingsSchema.safeParse({ voice: { transcriber: "scribe" } }).success
    ).toBe(false);
    expect([
      effectiveVoiceTranscriberOf(undefined, true),
      effectiveVoiceTranscriberOf("hybrid", true),
      effectiveVoiceTranscriberOf("hybrid", false),
      effectiveVoiceTranscriberOf("mai", false),
    ]).toStrictEqual(["local", "hybrid", "local", "mai"]);
  });
});

test("settings-voice-unpin-transcriber: cloud requires OpenRouter key and resetting revokes to local regardless of languages", async (): Promise<void> => {
  const peoplePath = join(TRUTH, "people.yaml");
  const peopleBefore = fs.readFileSync(peoplePath, "utf-8");
  const prevKey = Bun.env.OPENROUTER_API_KEY;
  Bun.env.OPENROUTER_API_KEY = "";
  let switches: Record<string, unknown> = {
    ai: false,
    engine: "claude",
    openAppAfterMinutes: 15,
    transcriber: "mai",
    transcription: true,
  };
  const server = voiceServer({
    "/switches": (body) => {
      if (typeof body === "object" && body !== null) {
        switches = { ...switches, ...body };
      }
      return switches;
    },
  });
  const capable = spyOn(hostPlatform, "isCapableHere").mockReturnValue(true);
  try {
    fs.writeFileSync(
      peoplePath,
      peopleBefore.replace(
        "    handles: { email: [owner@example.com] }",
        "    handles: { email: [owner@example.com] }\n    languages: [en, th]"
      )
    );
    await expect(set("voice.transcriber", "speech")).rejects.toThrow(NOT_DONE);
    await expect(set("voice.transcriber", "scribe")).rejects.toThrow(NOT_DONE);
    await expect(set("voice.transcriber", "hybrid")).rejects.toThrow(
      "connect OpenRouter"
    );
    await expect(set("voice.transcriber", "mai")).rejects.toThrow(
      "connect OpenRouter"
    );
    Bun.env.OPENROUTER_API_KEY = "sk-or-test";
    await expect(
      changeSetting([{ key: "voice.transcriber", value: "mai" }], "t", "typed")
    ).rejects.toThrow('"Are you sure?"');
    await set("voice.transcriber", "mai");
    expect([switches.transcriber, readSettings().voice?.transcriber]).toEqual([
      "mai",
      "mai",
    ]);
    await set("voice.transcriber", null);
    expect([switches.transcriber, readSettings().voice?.transcriber]).toEqual([
      "local",
      undefined,
    ]);
  } finally {
    capable.mockRestore();
    Bun.env.OPENROUTER_API_KEY = prevKey;
    fs.writeFileSync(peoplePath, peopleBefore);
    server.close();
  }
});

test("settings-engine-voice-stopped: changing engine succeeds while voice is set up but stopped, and reconcileVoiceSwitches syncs it on start", async (): Promise<void> => {
  const prevToken = process.env.VOICE_TOKEN;
  // Closed loopback port: voice is configured (`VOICE_TOKEN` set), but not answering.
  const down = voiceServer({});
  const closedUrl = readSettings().voice?.url;
  down.close();
  process.env.VOICE_TOKEN = "test-voice-token";
  setSettings({ voice: { url: closedUrl } });
  try {
    await set("engine", "codex");
    expect(readSettings().engine).toBe("codex");
  } finally {
    if (prevToken === undefined) {
      delete process.env.VOICE_TOKEN;
    } else {
      process.env.VOICE_TOKEN = prevToken;
    }
  }
  let switches: Record<string, unknown> = {
    ai: false,
    engine: "claude",
    openAppAfterMinutes: 15,
    transcriber: "mai",
    transcription: true,
  };
  const server = voiceServer({
    "/switches": (body) => {
      if (typeof body === "object" && body !== null) {
        switches = { ...switches, ...body };
      }
      return switches;
    },
  });
  try {
    expect(await reconcileVoiceSwitches(readSettings(), { tries: 1 })).toBe(
      true
    );
    expect(switches.engine).toBe("codex");
    expect(switches.transcriber).toBe("local");
  } finally {
    server.close();
  }
});

test("settings-backup-restarts-voice: pausing the backup and taking it up again each start the voice server again, which makes its own copy; setup's save doesn't", async (): Promise<void> => {
  const started = spyOn(voice, "voiceStart").mockResolvedValue({
    server: "restarted",
  });
  const jobs = spyOn(voice, "hasVoiceJobs").mockReturnValue(true);
  const before = readSettings();
  try {
    writeSettings(SETTINGS, {
      ...before,
      backup: { repository: "/Volumes/Made up" },
    });
    const save = (value: boolean) =>
      changeSetting([{ key: "backup", value }], "test", "tap", { by: "tap" });
    await save(false);
    expect(isBackupOn(readSettings())).toBe(false);
    expect(started).toHaveBeenCalledTimes(1);
    await save(true);
    expect(isBackupOn(readSettings())).toBe(true);
    expect(started).toHaveBeenCalledTimes(2);
    await changeSetting([{ key: "backup", value: false }], "test", "setup", {
      by: "tap",
    });
    expect(started).toHaveBeenCalledTimes(2);

    // One that fails is said, after his change is saved and recorded.
    const recorded = rowsOf(OWNER_CHANGES, OwnerChange).length;
    started.mockRejectedValueOnce(new Error("launchctl: made up"));
    await expect(save(true)).rejects.toThrow("Turn it off and on again");
    expect(isBackupOn(readSettings())).toBe(true);
    expect(rowsOf(OWNER_CHANGES, OwnerChange)).toHaveLength(recorded + 1);
  } finally {
    started.mockRestore();
    jobs.mockRestore();
    writeSettings(SETTINGS, before);
  }
});

test("settings-speech-try-again: only his yes asks voice start to retry failed speech", async (): Promise<void> => {
  const started = spyOn(voice, "voiceStart").mockResolvedValue({});
  const jobs = spyOn(voice, "hasVoiceJobs").mockReturnValue(true);
  try {
    const save = (value: boolean) =>
      changeSetting(
        [{ key: "voice.speechModelsConsent", value }],
        "test",
        "tap",
        { by: "tap" }
      );
    await save(true);
    await save(true);
    await save(false);
    expect(started.mock.calls.map(([, o]) => o?.retryFailedSpeech)).toEqual([
      retryFailedSpeech,
      retryFailedSpeech,
      undefined,
    ]);
  } finally {
    started.mockRestore();
    jobs.mockRestore();
  }
});

test("settings-pair-is-one: when the second key of a pair is refused, neither is saved", async (): Promise<void> => {
  const before = readSettings();
  await expect(
    changeSetting(
      [
        { key: "openAtLogin", value: before.openAtLogin === false },
        { key: "budget.monthlyUsd", value: "a lot" },
      ],
      "test",
      "tap",
      { by: "tap" }
    )
  ).rejects.toThrow();
  expect(readSettings()).toEqual(before);
});

test("structured-settings-editors: every composite value exposes editable schema fields", async (): Promise<void> => {
  const view = await readSettingsView({}, noSteps);
  for (const key of [
    "todoList",
    "appointmentsCalendar",
    "pastCalendar",
    "payments.payWith",
    "deviceNames",
    "agentService.roleSelections",
    "agentService.instanceDefaults",
    "agentService.claudeLogin",
    "personal.histories",
  ]) {
    const control = view.settings.find((s) => s.key === key)?.control;
    expect(control?.kind).toBe("page");
    expect(
      control?.kind === "page" ? typeof control.editor.kind : undefined
    ).toBe("string");
  }
});

test("settings-host-words: Windows projects computer words while macOS keeps Mac words", async (): Promise<void> => {
  const statuses = (steps: MacStep[] = []) =>
    Promise.resolve(new Map(steps.map((s) => [s.id, "done" as const])));
  const mac = await readSettingsView({}, statuses, false);
  const windows = await readSettingsView({}, statuses, true);
  expect(mac.sections.find((s) => s.id === "host")?.title).toBe("Your Mac");
  expect(windows.sections.find((s) => s.id === "host")?.title).toBe(
    "Your computer"
  );
  expect(JSON.stringify(windows)).not.toContain("your Mac");
  expect(mac.macStepWords?.button).toContain("your computer");
  expect(windows.macStepWords?.button).toContain("your computer");
  expect(windows.macSteps?.find((s) => s.id === "pair")?.canOpen).toBe(true);
  expect(
    windows.macSteps
      ?.filter((s) => s.id.startsWith("permission:"))
      .every((s) => !s.canOpen)
  ).toBe(true);
});

test("settings-spending-cap-removal-needs-confirmation", async (): Promise<void> => {
  await set("budget.monthlyUsd", 40);
  await expect(
    changeSetting(
      [{ key: "budget.monthlyUsd", value: null }],
      "remove cap",
      "typed"
    )
  ).rejects.toThrow('"Are you sure?"');
  await changeSetting(
    [{ key: "budget.monthlyUsd", value: null }],
    "remove cap",
    "typed",
    { by: "tap" }
  );
  expect(readSettings().budget?.monthlyUsd).toBeUndefined();
});

test("settings-unreachable-voice-is-unavailable-not-changed", async (): Promise<void> => {
  const view = await readSettingsView({}, noSteps);
  const voice = view.settings.filter(
    (s) => "isUnavailable" in s && s.isUnavailable === true
  );
  expect(voice.length).toBeGreaterThan(0);
  expect(voice.every((s) => s.value === null && !s.isChanged)).toBe(true);
});

test("settings-switches-preserve-config: pause/resume retains every configured service field and legacy input", async (): Promise<void> => {
  const { agentService } = SettingsSchema.parse({
    agentService: {
      agentsRepo: "/tmp/agents",
      claudeLogin: { configDir: "/tmp/claude", email: "owner@example.test" },
      defaultSelection: { instanceId: "codex", model: "default" },
      instanceDefaults: {
        pi: { options: [{ id: "thinking", value: "high" }] },
      },
      roleSelections: {
        main: {
          instanceId: "codex",
          model: "sample",
          options: [{ id: "reasoningEffort", value: "low" }],
        },
      },
    },
  });
  setSettings({
    agentService,
    backup: { password: "printf test", repository: "/tmp/restic" },
    connector: { origin: "https://kept.example.test" },
  });
  const configured = readSettings();
  async function cycle(key: "agentService" | "backup" | "connector") {
    await set(key, false);
    const paused = readSettings();
    expect(paused[key]).toStrictEqual({ ...configured[key], off: true });
    expect(
      {
        agentService: isAgentServiceOn,
        backup: isBackupOn,
        connector: isConnectorOn,
      }[key](paused)
    ).toBe(false);
    expect((await readSettingsView({ key }, noSteps)).settings[0]?.value).toBe(
      false
    );
    await set(key, true);
    expect(readSettings()[key]).toStrictEqual(configured[key]);
    await set(key, null);
    expect(readSettings()[key]).toStrictEqual(
      key === "connector" ? configured[key] : { ...configured[key], off: true }
    );
    await set(key, true);
    expect(readSettings()[key]).toStrictEqual(configured[key]);
  }
  await cycle("agentService");
  await cycle("backup");
  await cycle("connector");
  expect(SettingsSchema.safeParse({ connector: false }).success).toBe(false);
  expect(
    SettingsSchema.parse({ connector: { off: true } }).connector
  ).toStrictEqual({
    off: true,
  });
  expect(isConnectorOn(SettingsSchema.parse({}))).toBe(true);
  setSettings({ backup: null });
  await expect(set("backup", true)).rejects.toThrow("Backup is set up");
  // Going without a backup he never set up is his choice, kept; it still can't be turned on here, and Undo forgets it.
  await set("backup", false);
  expect(readSettings().backup).toStrictEqual({ off: true });
  expect(isBackupOn(readSettings())).toBe(false);
  await expect(set("backup", true)).rejects.toThrow("Backup is set up");
  await set("backup", null);
  expect(readSettings().backup).toBeUndefined();
  expect(() => SettingsSchema.parse({ backup: {} })).toThrow("repository");
});

test("list and calendar access are checked independently on both hosts, only on a targeted read", async () => {
  const google = spyOn(await import("../../core/gog"), "gogJson");
  const apple = spyOn(
    (await import("../../todo-list/apple-reminders")).reminders,
    "lists"
  ).mockRejectedValue(new Error("access denied"));
  const permission = spyOn(
    await import("../platform/mac-access"),
    "readRemindersPermission"
  ).mockResolvedValue("refused");
  const disk = spyOn(
    await import("../../core/file-access"),
    "readFullDiskAccessFor"
  ).mockReturnValue(true);
  const row = async (key: string, windows: boolean) =>
    (
      await readSettingsView(
        { key },
        () => Promise.resolve(new Map<never, never>()),
        windows
      )
    ).settings[0];
  const access = async (key: string, windows = false) => {
    const found = await row(key, windows);
    return found && "destinationAccess" in found
      ? found.destinationAccess
      : undefined;
  };
  const caption = async (key: string, windows: boolean) =>
    (await row(key, windows))?.caption;
  try {
    setSettings({
      todoList: { backend: "reminders" },
      appointmentsCalendar: { calendar: "work", account: "test@example.test" },
    });
    expect(await caption("todoList", true)).toContain("unavailable on Windows");
    expect(await access("todoList", true)).toEqual({ state: "unsupported" });
    expect(await row("todoList", true)).not.toHaveProperty("reminderZone");
    expect(apple).not.toHaveBeenCalled();
    expect(await access("todoList")).toEqual({ state: "unknown" });
    expect(apple).toHaveBeenCalledWith(2000);
    apple.mockResolvedValue([]);
    expect(await access("todoList")).toEqual({ state: "no_list" });
    disk.mockReturnValue(null);
    expect(await access("todoList")).toEqual({ state: "unknown" });
    disk.mockReturnValue(false);
    expect(await access("todoList")).toEqual({
      state: "full_disk_access",
      openStep: "permission:full_disk_access",
    });
    expect(apple).toHaveBeenCalledTimes(2);
    expect(permission).not.toHaveBeenCalled();
    disk.mockReturnValue(true);
    apple.mockResolvedValue([{ id: "1", title: "Work" }]);
    expect(await caption("todoList", false)).toContain("Access denied");
    expect(await access("todoList")).toEqual({
      state: "reminders_denied",
      openStep: "permission:reminders",
    });
    permission.mockResolvedValue("missing");
    expect(await access("todoList")).toEqual({
      state: "reminders_missing",
      openStep: "permission:reminders",
    });
    const missing = await caption("todoList", false);
    expect(missing).toContain("Access not allowed yet.");
    expect(missing).not.toContain("Access unverified");
    permission.mockResolvedValue("restricted");
    expect(await access("todoList")).toEqual({ state: "reminders_restricted" });
    permission.mockResolvedValue("done");
    expect(await access("todoList")).toEqual({ state: "readable" });
    expect(await caption("todoList", false)).not.toContain("Access unverified");
    expect(await row("todoList", false)).toHaveProperty(
      "reminderZone",
      Intl.DateTimeFormat().resolvedOptions().timeZone
    );
    permission.mockRejectedValue(new Error("helper unavailable"));
    expect(await access("todoList")).toEqual({ state: "unknown" });
    setSettings({
      todoList: { backend: "google", account: "test@example.test" },
    });
    google.mockResolvedValue({ tasklists: [{ id: "work" }] });
    expect(await row("todoList", false)).not.toHaveProperty("reminderZone");
    expect(await caption("todoList", true)).toContain(
      "dates only, without alarms. Lists readable"
    );
    google.mockRejectedValue(
      new gog.GoogleAccessRefused("invalid_grant", "google_sign_in")
    );
    expect(await caption("todoList", false)).toContain("Access denied");
    google.mockRejectedValue(new Error("network timeout"));
    expect(await caption("appointmentsCalendar", true)).toContain(
      "Access unverified"
    );
    google.mockResolvedValue({
      calendars: [
        { id: "other", accessRole: "owner" },
        { id: "work", accessRole: "reader" },
      ],
    });
    expect(await caption("appointmentsCalendar", false)).toContain(
      "No edit access"
    );
    google.mockResolvedValue({
      calendars: [{ id: "work", accessRole: "writer" }],
    });
    expect(await caption("appointmentsCalendar", true)).toContain(
      "Calendar allows edits"
    );
    expect(
      google.mock.calls.every(
        (c) => c[2].includes("--readonly") && c[4] === 2000
      )
    ).toBe(true);
    setSettings({ todoList: null, appointmentsCalendar: null });
    expect(await caption("todoList", false)).toBe("To-do list off.");
    expect(await caption("appointmentsCalendar", true)).toBe(
      "Appointments calendar off."
    );
    expect(await access("todoList")).toEqual({ state: "off" });
    expect(await access("appointmentsCalendar", true)).toEqual({
      state: "off",
    });
    expect(google).toHaveBeenCalledTimes(6);
  } finally {
    disk.mockRestore();
    permission.mockRestore();
    google.mockRestore();
    apple.mockRestore();
  }
});

test("destination checks stay with the selected Google account and usable results", async () => {
  const tasks = "tasks@example.test";
  const calendar = "calendar@example.test";
  setSettings({
    todoList: { backend: "google", account: tasks },
    appointmentsCalendar: { account: calendar, calendar: "primary" },
  });
  const google = spyOn(gog, "gogJson").mockResolvedValue({});
  const check = async (key: string, state: string) => {
    const { settings } = await readSettingsView({ key });
    expect(settings[0]).toMatchObject({
      destinationAccess: { state },
      value: { account: key === "todoList" ? tasks : calendar },
    });
    expect(google.mock.calls.at(-1)?.[1]).toBe(
      key === "todoList" ? tasks : calendar
    );
  };
  try {
    const section = await readSettingsView({ section: "todosAndCalendar" });
    expect(JSON.stringify(section)).not.toContain("destinationAccess");
    // No check ran, and the settings window has only this caption to say so.
    for (const key of ["todoList", "appointmentsCalendar"])
      expect(section.settings.find((s) => s.key === key)?.caption).toContain(
        "Access unverified."
      );
    expect(google).not.toHaveBeenCalled();
    for (const key of ["todoList", "appointmentsCalendar"]) {
      for (const reason of ["google_sign_in", "google_scope"] as const) {
        google.mockRejectedValue(
          new gog.GoogleAccessRefused("private", reason)
        );
        await check(key, reason);
      }
      google.mockRejectedValue(new Error("access denied invalid_grant"));
      await check(key, "unknown");
    }
    google.mockResolvedValue({ tasklists: [] });
    await check("todoList", "no_list");
    for (const result of [
      {},
      { tasklists: [{}] },
      { tasklists: [], nextPageToken: "another" },
    ]) {
      google.mockResolvedValue(result);
      await check("todoList", "unknown");
    }
    const primary = { id: "main", primary: true };
    for (const [accessRole, state] of [
      ["reader", "calendar_read_only"],
      ["owner", "calendar_editor"],
      ["unrecognized", "unknown"],
    ] as const) {
      google.mockResolvedValue({ calendars: [{ ...primary, accessRole }] });
      await check("appointmentsCalendar", state);
    }
    google.mockResolvedValue({
      calendars: [{ id: "other", accessRole: "writer" }],
    });
    await check("appointmentsCalendar", "unknown");
  } finally {
    google.mockRestore();
  }
});

test("Ask Life inherits setup and only changes through a confirmed catalog choice", async () => {
  const agent = { instanceId: "codex", model: "small" };
  const key = "agentService.roleSelections";
  const choices = spyOn(catalog, "readAgentChoices").mockReturnValue({
    at: "2026-01-01T10:00:00Z",
    instances: [
      {
        instanceId: "codex",
        driver: "codex",
        label: "Codex",
        models: [{ id: "small", name: "Small", options: [] }],
      },
    ],
  });
  try {
    setSettings({ agentService: { setupProvider: "codex" } });
    const v = await readSettingsView({ section: "agents" }, () =>
      Promise.resolve(new Map<string, MacStepStatus>())
    );
    const role = v.settings.find((s) => s.key === key);
    expect(role?.label).toBe("Ask Life model");
    const picker = {
      account: "Codex",
      instanceId: "codex",
      model: "Small",
      modelId: "small",
    };
    expect(role?.choices).toEqual([
      { label: "Use ChatGPT from setup", value: null },
      { agent: picker, label: "Codex · Small", value: { main: agent } },
    ]);
    expect(
      v.settings.find((s) => s.key === "agentService.defaultSelection")
        ?.choices?.[0]?.label
    ).toBe("ChatGPT from setup");
    await expect(
      changeSetting([{ key, value: { main: agent } }], "test", "tap")
    ).rejects.toThrow("Are you sure?");
    await set(key, role?.choices?.[1]?.value);
    const changed = await readSettingsView({ key }, () =>
      Promise.resolve(new Map<string, MacStepStatus>())
    );
    expect(changed.settings[0]?.caption).toContain("Codex · Small");
    expect(readSettings().agentService?.roleSelections).toEqual({
      main: agent,
    });
    await expect(
      changeSetting([{ key, value: null }], "test", "tap")
    ).rejects.toThrow("Are you sure?");
    choices.mockReturnValue({
      at: "2026-01-01T11:00:00Z",
      instances: [
        {
          instanceId: "codex",
          driver: "codex",
          label: "Codex",
          models: [
            {
              id: "small",
              name: "Small",
              options: [
                {
                  id: "effort",
                  type: "select",
                  label: "Effort",
                  role: "reasoning",
                  values: [{ id: "medium", label: "Medium" }],
                },
              ],
            },
          ],
        },
      ],
    });
    const inherited = await readSettingsView({ key }, () =>
      Promise.resolve(new Map<string, MacStepStatus>())
    );
    expect(inherited.settings[0]?.choices?.[1]).toEqual({
      agent: { ...picker, effort: "Default" },
      label: "Codex · Small · Default effort",
      value: { main: agent },
    });
    const inheritedChoice = inherited.settings[0]?.choices?.[2];
    expect(
      inheritedChoice !== undefined && "agent" in inheritedChoice
        ? inheritedChoice.agent
        : undefined
    ).toEqual({
      ...picker,
      effort: "Medium",
    });
    const main = await readSettingsView(
      { key: "agentService.defaultSelection" },
      () => Promise.resolve(new Map<string, MacStepStatus>())
    );
    const mainChoice = main.settings[0]?.choices?.[1];
    expect(
      mainChoice !== undefined && "agent" in mainChoice
        ? mainChoice.agent
        : undefined
    ).toEqual({
      ...picker,
      effort: "Medium",
    });
    await set(key, null);
    expect(readSettings().agentService).toEqual({ setupProvider: "codex" });
  } finally {
    choices.mockRestore();
  }
});

test("phone agent settings show active account limit, backup choice and expiry cleanly", async () => {
  const future = new Date(Date.now() + 2 * 3_600_000).toISOString();
  const expired = new Date(Date.now() - 60_000).toISOString();
  const instances = [
    {
      driver: "codex",
      instanceId: "codex",
      label: "Codex",
      models: [{ id: "small", name: "Small", options: [] }],
    },
    {
      driver: "claudeAgent",
      instanceId: "claudeAgent",
      label: "Claude",
      models: [{ id: "opus", name: "Opus", options: [] }],
    },
  ];
  const choices = spyOn(catalog, "readAgentChoices").mockReturnValue({
    accounts: [
      {
        instanceId: "codex",
        limit: { kind: "session", resetsAt: future, windowDurationMins: 300 },
      },
      { instanceId: "claudeAgent" },
    ],
    at: new Date().toISOString(),
    backup: { instanceId: "claudeAgent", model: "opus" },
    instances,
  });
  try {
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "small" },
      },
    });
    const limited = await readSettingsView({ section: "agents" }, () =>
      Promise.resolve(new Map<string, MacStepStatus>())
    );
    const defaultRow = limited.settings.find(
      (s) => s.key === "agentService.defaultSelection"
    );
    expect(defaultRow?.caption).toContain(
      "Codex reached its 5-hour limit until"
    );
    expect(defaultRow?.caption).toContain(
      "Backup: Claude · Opus. Change in AI accounts on your"
    );

    // Explicit Ask Life override notes that automatic backup does not apply.
    setSettings({
      agentService: {
        defaultSelection: { instanceId: "codex", model: "small" },
        roleSelections: { main: { instanceId: "codex", model: "small" } },
      },
    });
    const customRole = await readSettingsView({ section: "agents" }, () =>
      Promise.resolve(new Map<string, MacStepStatus>())
    );
    const roleRow = customRole.settings.find(
      (s) => s.key === "agentService.roleSelections"
    );
    expect(roleRow?.caption).toContain("Codex reached its 5-hour limit until");
    expect(roleRow?.caption).toContain(
      "Automatic backup does not apply while Ask Life uses a custom model."
    );

    // Expired limits are ignored; backup remains shown without claiming a block.
    choices.mockReturnValue({
      accounts: [
        {
          instanceId: "codex",
          limit: {
            kind: "session",
            resetsAt: expired,
            windowDurationMins: 300,
          },
        },
      ],
      at: new Date().toISOString(),
      backup: { instanceId: "claudeAgent", model: "opus" },
      instances,
    });
    const afterReset = await readSettingsView({ section: "agents" }, () =>
      Promise.resolve(new Map<string, MacStepStatus>())
    );
    const afterDefault = afterReset.settings.find(
      (s) => s.key === "agentService.defaultSelection"
    );
    expect(afterDefault?.caption).not.toContain("reached its");
    expect(afterDefault?.caption).toContain("Backup: Claude · Opus.");
  } finally {
    choices.mockRestore();
  }
});

test("readSettingsView caches hostPower probes briefly, keeps unlock fresh, and invalidates on changeSetting", async () => {
  const probe = spyOn(neverSleep, "readHostPower").mockResolvedValue({
    battery: 100,
    hasBattery: true,
    isGranted: false,
    isPluggedInOnly: false,
    isWanted: false,
    isHeld: false,
    isOnBattery: false,
    state: "off",
  });
  const unlockProbe = spyOn(unlockMac, "readUnlock").mockResolvedValue({
    isLocked: false,
  });
  const noSteps = () => Promise.resolve(new Map<string, MacStepStatus>());
  try {
    await readSettingsView({ section: "host" }, noSteps, false);
    await readSettingsView({ section: "host" }, noSteps, false);
    expect(probe).toHaveBeenCalledTimes(1);
    // A checkout on Linux, where the hosted suite runs, has nothing to unlock.
    const reads = hostPlatform.unlocksFromPhone ? 1 : 0;
    expect(unlockProbe).toHaveBeenCalledTimes(2 * reads);

    await changeSetting(
      [{ key: "preferences.calendarReminderMinutes", value: 5 }],
      "set the reminder",
      "typed"
    );
    await readSettingsView({ section: "host" }, noSteps, false);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(unlockProbe).toHaveBeenCalledTimes(3 * reads);
  } finally {
    await changeSetting(
      [{ key: "preferences.calendarReminderMinutes", value: null }],
      "reset the reminder",
      "typed"
    );
    probe.mockRestore();
    unlockProbe.mockRestore();
  }
});

test("unlock-switch: his tap turns it on and off", async () => {
  const was = readSettings();
  const set = (value: boolean | null) =>
    changeSetting([{ key: "host.unlockFromPhone", value }], "his tap", "tap", {
      by: "tap",
    });
  try {
    await set(true);
    expect(readSettings().host?.unlockFromPhone).toBe(true);
    await set(false);
    expect(readSettings().host?.unlockFromPhone).not.toBe(true);
  } finally {
    writeSettings(SETTINGS, was);
  }
});

test("one-ai-for-all: another AI for agents takes Ask Life and each scope's start with it; who may see a scope stays", async (): Promise<void> => {
  await set("agentService", true);
  const on = (instanceId: string) => ({ instanceId, model: "made-up-model" });
  await set("agentService.defaultSelection", on("codex"));
  await set("agentService.roleSelections", { main: on("claudeAgent") });
  setSettings({
    ...readSettings(),
    agentService: {
      ...readSettings().agentService,
      scopes: {
        "area:home": { allowed: ["claudeAgent"], selection: on("codex") },
        "area:work": { selection: on("codex") },
      },
    },
  });
  // The same AI, another model: his own choices stay.
  await set("agentService.defaultSelection", {
    instanceId: "codex",
    model: "made-up-other",
  });
  expect(readSettings().agentService?.roleSelections).toBeDefined();
  await set("agentService.defaultSelection", on("claudeAgent"));
  expect(readSettings().agentService).toStrictEqual({
    defaultSelection: on("claudeAgent"),
    scopes: { "area:home": { allowed: ["claudeAgent"] } },
  });
});

test("resetting phone.siri stores false instead of removing the key", async (): Promise<void> => {
  await set("phone.siri", true);
  expect(readSettings().phone?.siri).toBe(true);
  await set("phone.siri", null);
  expect(readSettings().phone?.siri).toBe(false);
  expect(migrateSettingsFile(SETTINGS).changed).toBe(false);
  expect(readSettings().phone?.siri).toBe(false);
});

test("setting_toggled emits closed-enum toggles with 60s bucket progression and ignores unknown or reporting.* keys", async (): Promise<void> => {
  resetSettingToggleWindow();
  const reporting = await import("../../core/developer-reporting");
  const send = spyOn(reporting, "reportToDeveloper").mockImplementation(
    () => undefined
  );
  try {
    setSettings({ reporting: { analytics: [crypto.randomUUID(), 0] } });
    // Allowlisted boolean through changeSetting: 1st, 2nd, 3rd toggle within 60s.
    await set("phone.siri", true);
    await set("phone.siri", false);
    await set("phone.siri", true);
    // No-op write (already true) does not emit.
    await set("phone.siri", true);
    // Non-allowlisted boolean and reporting.* never emit.
    await set("phone.haptics", false);
    await set("reporting.analytics", false);
    await set("reporting.diagnostics", false);
    reportSettingToggle("host.neverSleep", true, false, 500);
    expect(send.mock.calls).toHaveLength(3);
    setSettings({ reporting: { analytics: [crypto.randomUUID(), 900] } });
    reportSettingToggle("host.neverSleep", true, false, 800);
    // Unknown key directly to helper never emits.
    reportSettingToggle("unknown.secretKey", false, true, 1_000);
    // Rolling 60s window expires after 60s and restarts at "1".
    reportSettingToggle("host.neverSleep", true, false, 1_000);
    reportSettingToggle("host.neverSleep", false, true, 20_000);
    reportSettingToggle("host.neverSleep", true, false, 40_000);
    reportSettingToggle("host.neverSleep", false, true, 120_000);

    expect(send.mock.calls.map(([, event]) => event)).toStrictEqual([
      {
        event: "setting_toggled",
        settingKey: "phone_siri",
        to: "on",
        togglesIn60sBucket: "1",
      },
      {
        event: "setting_toggled",
        settingKey: "phone_siri",
        to: "off",
        togglesIn60sBucket: "2",
      },
      {
        event: "setting_toggled",
        settingKey: "phone_siri",
        to: "on",
        togglesIn60sBucket: "3+",
      },
      {
        event: "setting_toggled",
        settingKey: "neverSleep",
        to: "off",
        togglesIn60sBucket: "1",
      },
      {
        event: "setting_toggled",
        settingKey: "neverSleep",
        to: "on",
        togglesIn60sBucket: "2",
      },
      {
        event: "setting_toggled",
        settingKey: "neverSleep",
        to: "off",
        togglesIn60sBucket: "3+",
      },
      {
        event: "setting_toggled",
        settingKey: "neverSleep",
        to: "on",
        togglesIn60sBucket: "1",
      },
    ]);
  } finally {
    send.mockRestore();
    resetSettingToggleWindow();
  }
});

test("Settings explains a paused choice and keeps a missing choice by name", async () => {
  const model = "example/large";
  const missing = "example/missing";
  const read = spyOn(auth, "readOpenRouterCatalog").mockResolvedValue({
    fetchedAt: Date.now(),
    models: [
      {
        id: model,
        name: "Large",
        created: 0,
        contextLength: 64000,
        inputPerM: 1,
        outputPerM: 2,
      },
    ],
    flagged: new Set([model]),
    zdrByModel: new Map(),
    endpointsByModel: new Map([[model, []]]),
  });
  const choices = spyOn(catalog, "readAgentChoices").mockReturnValue({
    at: new Date().toISOString(),
    instances: [
      {
        instanceId: "pi",
        driver: "pi",
        label: "Pi",
        models: [{ id: `openrouter/${model}`, name: "Large", options: [] }],
      },
    ],
  });
  try {
    setSettings({
      engine: "openrouter",
      openrouter: { model },
      agentService: {
        defaultSelection: { instanceId: "pi", model: `openrouter/${model}` },
      },
    });
    const view = () =>
      readSettingsView({ section: "agents" }, () =>
        Promise.resolve(new Map<string, MacStepStatus>())
      );
    const paused = await view();
    expect(paused.openRouterModels).toMatchObject([
      { id: model, retention: "flagged", isAccepted: false },
    ]);
    expect(paused.openRouterPauses).toEqual(
      (["memory", "agents"] as const).map((use) => ({
        model,
        name: "Large",
        reason: "retention",
        use,
      }))
    );
    const choice = paused.settings
      .find((s) => s.key === "agentService.defaultSelection")
      ?.choices?.find(
        (c) => "agent" in c && c.agent?.openRouterModel === model
      );
    expect(choice).toMatchObject({
      agent: {
        openRouterModel: model,
        retention: "flagged",
        isAccepted: false,
      },
    });
    for (const from of ["typed", "spoken", "agent", "terminal"] as const)
      await expect(
        changeSetting([], "keep using it", from, undefined, undefined, model)
      ).rejects.toThrow("Choose this model in Settings");
    await changeSetting([], "tap", "tap", undefined, undefined, model);
    expect((await view()).openRouterPauses).toBeUndefined();
    const snapshot = await auth.readOpenRouterCatalog();
    snapshot?.endpointsByModel.delete(model);
    clearDisplayProbes();
    const unavailable = spyOn(auth, "ensureModelEndpoints").mockResolvedValue(
      undefined
    );
    try {
      expect((await view()).openRouterPauses).toMatchObject([
        { use: "memory", reason: "unchecked" },
        { use: "agents", reason: "unchecked" },
      ]);
    } finally {
      unavailable.mockRestore();
      snapshot?.endpointsByModel.set(model, []);
    }
    setSettings({ openrouter: { model: missing, mayKeepCopy: [model] } });
    const lost = await view();
    expect(lost.openRouterPauses).toEqual([
      { model: missing, name: missing, reason: "unchecked", use: "memory" },
    ]);
    expect(
      lost.openRouterModels?.find((m) => m.id === missing)?.retention
    ).toBe("unknown");
  } finally {
    read.mockRestore();
    choices.mockRestore();
  }
});

test("readSettingsView does not fetch live OpenRouter catalog when OpenRouter is inactive and no Pi account is connected", async () => {
  const previousKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "sk-or-test-unused-key";
  const read = spyOn(auth, "readOpenRouterCatalog").mockResolvedValue(
    undefined
  );
  const choices = spyOn(catalog, "readAgentChoices").mockReturnValue({
    at: new Date().toISOString(),
    instances: [
      {
        instanceId: "claudeAgent",
        driver: "claudeAgent",
        label: "Claude",
        models: [{ id: "claude-sonnet", name: "Sonnet", options: [] }],
      },
    ],
  });
  try {
    setSettings({ engine: "claude", agentService: {} });
    clearDisplayProbes();
    await readSettingsView({ section: "ai" }, () =>
      Promise.resolve(new Map<string, MacStepStatus>())
    );
    expect(read).not.toHaveBeenCalled();
  } finally {
    if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previousKey;
    read.mockRestore();
    choices.mockRestore();
  }
});

test("missing saved providers leave AI settings available for explicit replacement", async () => {
  const offline = spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("offline")
  );
  try {
    setSettings({
      engine: "missing-plugin",
      backfillEngine: "missing-plugin",
      portraitEngine: "missing-plugin",
    });
    const view = await readSettingsView({ section: "ai" });
    expect(view.aiOverview?.memory).toMatchObject({
      engine: "missing-plugin",
      provider: "Unavailable",
      status: "Choose an AI account",
    });
    expect(offline).not.toHaveBeenCalled();
    await set("engine", "claude");
    expect(readSettings()).toMatchObject({
      engine: "claude",
      backfillEngine: "missing-plugin",
      portraitEngine: "missing-plugin",
    });
  } finally {
    offline.mockRestore();
  }
});

test("voice setting writes surface plain recovery copy without token details, while live HTTP failures stay distinct", async () => {
  const prevToken = process.env.VOICE_TOKEN;
  delete process.env.VOICE_TOKEN;
  try {
    await expect(set("vocabulary", ["Nadia"])).rejects.toThrow(
      `Not done: ${VOICE_SERVER_NOT_READY}`
    );
  } finally {
    if (prevToken !== undefined) {
      process.env.VOICE_TOKEN = prevToken;
    }
  }
  const server = voiceServer({});
  const failed = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, { status: 500 })
  );
  try {
    await expect(set("vocabulary", ["Nadia"])).rejects.toThrow(
      "Not done: the voice server didn't take it (voice server PUT /vocabulary: 500)."
    );
  } finally {
    failed.mockRestore();
    server.close();
  }
});
