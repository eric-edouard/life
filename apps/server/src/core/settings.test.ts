import { expect, test } from "bun:test";
import {
  readdirSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PI_FLASH } from "./model-selection";
import { Preferences } from "./preferences";
import {
  migrateSettingsFile,
  readBackfillEngine,
  readMessagingSignals,
  readSettings,
  SETTINGS,
  Settings,
  setSettings,
  settings,
  writeSettings,
} from "./settings";

test("a corrupt settings file throws instead of switching engine; a missing one is every default, and no engine", () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-settings-")), "s.json");
  expect(readSettings(path)).toEqual({
    agentReportSenders: [],
    memoryLanguage: "English",
    messaging: { agentReplies: false, readReceipts: {}, typing: {} },
    sources: [],
  });
  writeFileSync(path, '{"engine": "co');
  expect(() => readSettings(path)).toThrow();
});

// asks-answerer-retired (9 Dec 2026; rebuild, 10 Dec): the retired keys (the asks answerer, automatic assignment pace, the
// relationship reads, voice's own backup switch) are no longer read; the strict schema refuses a file still holding one,
// and the rebuild's one migration drops them (docs/plans/2026-12-10-rebuild-data-changes.md).
test("settings-refuses-retired-keys / asks-answerer-retired: a retired key refuses the whole settings file", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-settings-"));
  for (const [i, retired] of [
    { agentService: { asksAnsweredBy: "t3-test", runtimes: {} } },
    { agentService: { handOut: { aDay: 3, cardsWaiting: 5 } } },
    { personal: { personas: {}, relationshipReads: {} } },
    { voice: { backups: true, speakers: false } },
    { agents: {} },
    { notifications: {} },
    { aura: {} },
  ].entries()) {
    const path = join(dir, `${i}.json`);
    const text = JSON.stringify({ engine: "codex", ...retired });
    writeFileSync(path, text);
    expect(() => readSettings(path)).toThrow();
    expect(Bun.file(path).size).toBe(Buffer.byteLength(text));
  }
});

test("setSettings changes one part and keeps the others", () => {
  const before = readSettings();
  try {
    setSettings({ engine: "codex" });
    expect(readSettings()).toEqual({ ...before, engine: "codex" });
    expect(settings().engine).toBe("codex");
  } finally {
    setSettings({ engine: before.engine });
  }
});

test("settings set with one bad part writes nothing", () => {
  const before = readSettings();
  expect(() =>
    setSettings({ engine: "codex", sources: ["nowhere"] as never })
  ).toThrow();
  expect(readSettings()).toEqual(before);
});

test("the historical engine is optional and strict, independent of the ordinary engine", () => {
  expect(
    Settings.parse({ engine: "openrouter" }).backfillEngine
  ).toBeUndefined();
  expect(
    Settings.parse({ backfillEngine: "codex", engine: "openrouter" })
  ).toMatchObject({
    backfillEngine: "codex",
    engine: "openrouter",
  });
  expect(Settings.safeParse({ backfillEngine: "unknown" }).success).toBe(false);
  expect(
    Settings.safeParse({ backfillEngine: "codex", inferred: true }).success
  ).toBe(false);
});

test("the renamed settings parse, and the old names are refused", () => {
  const renamed = {
    appointmentsCalendar: { account: "a@example.com", calendar: "Life" },
    deviceNames: {},
    pastCalendar: { calendar: "Past" },
    personal: { histories: { from: "2025-01" }, personas: {} },
    reposFolder: "~/Work",
    sources: ["told-life"],
    todoList: { backend: "reminders" },
  };
  expect(() => Settings.parse(renamed)).not.toThrow();
  for (const old of ["todo_list", "repos", "past", "history", "devices"]) {
    expect(() => Settings.parse({ [old]: renamed.todoList })).toThrow();
  }
});

test("a malformed file is refused: a non-object part", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-settings-"));
  for (const [i, bad] of [
    { agentService: true },
    { personal: [] },
    [],
  ].entries()) {
    const path = join(dir, `${i}.json`);
    writeFileSync(path, JSON.stringify(bad));
    expect(() => readSettings(path)).toThrow();
  }
});

test("settings-cross-process-freshness: a process reads changes without invalidation", () => {
  const before = readSettings();
  try {
    setSettings({ engine: "claude" });
    const unchanged = settings();
    expect(settings()).toBe(unchanged);
    // The file changes behind this process's back, as setup's own `init` process changes it.
    const child = Bun.spawnSync([
      process.execPath,
      "-e",
      `
      import { writeFileSync, renameSync } from "node:fs";
      const path = ${JSON.stringify(SETTINGS)};
      writeFileSync(path + ".next", ${JSON.stringify(JSON.stringify({ ...before, engine: "codex" }))});
      renameSync(path + ".next", path);
    `,
    ]);
    expect(child.exitCode).toBe(0);

    expect(settings().engine).toBe("codex");
    writeFileSync(SETTINGS, "{");
    expect(() => settings()).toThrow();
    writeSettings(SETTINGS, { engine: "invalid" });
    expect(() => settings()).toThrow();
    rmSync(SETTINGS);
    expect(settings().engine).toBeUndefined();
    writeSettings(SETTINGS, { engine: "claude" });
    expect(settings().engine).toBe("claude");
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("preferences-safety-not-settable: his preferences are only Life's pacing; no safety rule is a setting or a preference", () => {
  expect(Object.keys(Preferences.shape).toSorted()).toEqual([
    "askWithinDays",
    "autoAddDaily",
    "calendarReminderMinutes",
    "callsPastSpendingStop",
    "cardDeadlineMarginHours",
    "cardMaxHoldHours",
    "eventWakeGapMinutes",
    "importantWorkStopTimes",
    "minInterruptImpact",
    "notNowHoldHours",
    "ownPromiseWaitHours",
    "pastMonthWakeDelayMinutes",
    "urgentWithinHours",
    "wakeSettleSeconds",
    "workSpendingStopPercent",
  ]);
  for (const safety of [
    { sendGuard: false },
    { preferences: { sendGuard: false } },
    { preferences: { exactDraftSend: false } },
    { preferences: { askWithinDays: 31 } },
    { preferences: { minInterruptImpact: "none" } },
  ]) {
    expect(Settings.safeParse(safety).success).toBe(false);
  }
  expect(
    Settings.safeParse({ preferences: { sendGuard: false } }).success
  ).toBe(false);
});

test("the backfill runs on his engine unless he names another", () => {
  const before = readSettings();
  try {
    setSettings({ backfillEngine: "openrouter", engine: "claude" });
    expect(readBackfillEngine()).toBe("openrouter");
    setSettings({ backfillEngine: null });
    expect(readBackfillEngine()).toBe("claude");
  } finally {
    setSettings({ backfillEngine: null, engine: before.engine ?? null });
  }
});

// messaging-defaults-in-schema (owner, 9 Dec 2026): every key of the messaging block keeps its default in the schema alone.
test("settings-external-write: same-size in-place edits and repeated corrupt reads never return stale values", () => {
  const before = readSettings();
  try {
    writeFileSync(SETTINGS, JSON.stringify({ budget: { monthlyUsd: 40 } }));
    expect(settings().budget?.monthlyUsd).toBe(40);
    writeFileSync(SETTINGS, JSON.stringify({ budget: { monthlyUsd: 50 } }));
    expect(settings().budget?.monthlyUsd).toBe(50);
    writeFileSync(SETTINGS, "{");
    expect(() => settings()).toThrow();
    expect(() => settings()).toThrow();
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("his read receipts switch is read again once settings.json is rewritten", () => {
  const before = readSettings().messaging;
  try {
    expect(readMessagingSignals("line").readReceipts).toBe(false);
    setSettings({ messaging: { ...before, readReceipts: { line: true } } });
    expect(readMessagingSignals("line").readReceipts).toBe(true);
  } finally {
    setSettings({ messaging: before });
  }
});

test("convert saved OpenRouter pins just once, keep other accounts and reject unrelated damage before writing", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-pins-"));
  const file = join(dir, "settings.json");
  const pin = {
    instanceId: "pi",
    model: "openrouter/other",
    options: [{ id: "thinking", value: "low" }],
  };
  const other = { instanceId: "codex", model: "custom" };
  const old = {
    openrouter: { model: "~deepseek/deepseek-pro-latest", speed: "balanced" },
    agentService: {
      defaultSelection: pin,
      scopes: {
        "project:sample": { selection: pin },
        "area:home": { selection: other },
      },
      instanceDefaults: { pi: { model: pin.model } },
    },
  };
  try {
    const bad = JSON.stringify({ ...old, subscriptionReservePercent: 101 });
    writeFileSync(file, bad);
    expect(() => readSettings(file)).toThrow();
    expect(() => migrateSettingsFile(file, dir)).toThrow();
    expect(readFileSync(file, "utf8")).toBe(bad);
    expect(readdirSync(dir)).toEqual(["settings.json"]);
    writeFileSync(file, JSON.stringify(old));
    // Pure readSettings never mutates unmigrated settings.json on disk.
    expect(() => readSettings(file)).toThrow();
    expect(readdirSync(dir)).toEqual(["settings.json"]);
    const migrated = migrateSettingsFile(file, dir);
    expect(migrated.changed).toBe(true);
    const converted = migrated.settings;
    expect(converted.openrouter).toEqual({ speed: "balanced" });
    const next = { ...pin, model: PI_FLASH };
    expect(converted.agentService).toMatchObject({
      defaultSelection: next,
      scopes: {
        "project:sample": { selection: next },
        "area:home": { selection: other },
      },
      instanceDefaults: { pi: { model: PI_FLASH } },
    });
    expect(readSettings(file)).toEqual(converted);
    const backups = readdirSync(dir).filter((name) =>
      name.startsWith("settings.json.before-flash-")
    );
    expect(backups).toHaveLength(1);
    const [backupName] = backups;
    if (backupName === undefined) {
      throw new Error("expected backup file");
    }
    expect(JSON.parse(readFileSync(join(dir, backupName), "utf8"))).toEqual(
      old
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
