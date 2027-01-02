import { expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { HOME } from "./platform";
import { Preferences } from "./preferences";
import {
  expand,
  migrateSettingsFile,
  needsSettingsMigration,
  readBackfillEngine,
  readMessagingSignals,
  readSettings,
  SETTINGS,
  Settings,
  setSettings,
  settings,
  writeSettings,
} from "./settings";

test("home paths expand with native separators without resolving links or changing backends", () => {
  expect(expand("~")).toBe(HOME);
  expect(expand("~/folder/repo")).toBe(join(HOME, "folder", "repo"));
  expect(expand("~/link/../repo")).toBe([HOME, "link", "..", "repo"].join(sep));
  for (const path of [
    "~user/repo",
    "~\\repo",
    "/root/repo",
    "s3:example.invalid/~/repo",
  ]) {
    expect(expand(path)).toBe(path);
  }
});

test("a corrupt settings file throws instead of switching engine; a missing one is every default, and no engine", () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-settings-")), "s.json");
  expect(readSettings(path)).toEqual({
    agentReportSenders: [],
    memoryLanguage: "English",
    messaging: {
      agentReplies: false,
      groupNotifications: "all",
      messageNotifications: {},
      readReceipts: {},
      typing: {},
    },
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

test("retiring the agent notes path keeps every other choice, with one backup and no folder access", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-old-settings-"));
  try {
    const file = join(dir, "settings.json");
    const kept = {
      agentService: { off: true, keepAwake: false },
      phone: { siri: false },
    };
    const before = JSON.stringify({
      ...kept,
      agentService: {
        ...kept.agentService,
        agentsRepo: join(dir, "unavailable"),
      },
    });
    writeFileSync(file, before);
    expect(() => readSettings(file)).toThrow();
    expect(needsSettingsMigration(file)).toBe(true);
    expect(migrateSettingsFile(file, dir).changed).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(kept);
    expect(readSettings(file)).toMatchObject(kept);
    expect(needsSettingsMigration(file)).toBe(false);
    expect(migrateSettingsFile(file, dir).changed).toBe(false);
    const others = readdirSync(dir).filter((name) => name !== "settings.json");
    expect(others).toHaveLength(1);
    expect(readFileSync(join(dir, others[0] ?? ""), "utf8")).toBe(before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
    setSettings({ backfillFrom: "not-a-date", engine: "codex" })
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
  expect(Settings.safeParse({ backfillEngine: "UNKNOWN" }).success).toBe(false);
  expect(
    Settings.safeParse({ backfillEngine: "codex", inferred: true }).success
  ).toBe(false);
});

test("the engine of the portraits is optional and accepts any configured engine", () => {
  expect(
    Settings.parse({ engine: "openrouter" }).portraitEngine
  ).toBeUndefined();
  for (const portraitEngine of ["claude", "codex", "openrouter"] as const) {
    expect(
      Settings.parse({ engine: "openrouter", portraitEngine })
    ).toMatchObject({ engine: "openrouter", portraitEngine });
  }
  expect(Settings.safeParse({ portraitEngine: "UNKNOWN" }).success).toBe(false);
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
    writeSettings(SETTINGS, { engine: "INVALID" });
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
    "calendarReminderMinutes",
    "callsPastSpendingStop",
    "cardDeadlineMarginHours",
    "importantWorkStopTimes",
    "minInterruptImpact",
    "pastMonthWakeDelayMinutes",
    "workSpendingStopPercent",
  ]);
  for (const safety of [
    { sendGuard: false },
    { preferences: { sendGuard: false } },
    { preferences: { exactDraftSend: false } },
    { preferences: { calendarReminderMinutes: 1441 } },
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
  const sameTick = new Date("2026-12-28T12:00:00.000Z");
  try {
    writeFileSync(SETTINGS, JSON.stringify({ budget: { monthlyUsd: 40 } }));
    utimesSync(SETTINGS, sameTick, sameTick);
    expect(settings().budget?.monthlyUsd).toBe(40);
    writeFileSync(SETTINGS, JSON.stringify({ budget: { monthlyUsd: 50 } }));
    // Reproduce coarse Windows NTFS mtime ticks where an in-place same-size edit keeps inode, size, and mtime identical.
    utimesSync(SETTINGS, sameTick, sameTick);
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
    expect(converted.agentService).toMatchObject({
      defaultSelection: pin,
      scopes: {
        "project:sample": { selection: pin },
        "area:home": { selection: other },
      },
      instanceDefaults: { pi: { model: pin.model } },
    });
    expect(readSettings(file)).toEqual(converted);
    const backups = readdirSync(dir).filter((name) =>
      name.startsWith("settings.json.before-conversion-")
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

// What `init` wrote until v0.12, and full picks of that time: every later Life refused them at its start. With no default
// runtime, agents ran on the memory engine's own.
const CODEX_PICK = {
  model: "sample-model",
  options: [{ id: "reasoningEffort", value: "high" }],
};
const PI_PICK = {
  model: "openrouter/other/sample",
  options: [{ id: "thinking", value: "low" }],
};
const OLD_RUNTIMES = {
  claude: {},
  codex: { effort: "high", model: "sample-model" },
  pi: { effort: "low", model: "openrouter/other/sample" },
};
test.each([
  [
    "claude",
    { runtimes: {} },
    { defaultSelection: { instanceId: "claudeAgent" } },
  ],
  ["codex", { runtimes: {} }, { defaultSelection: { instanceId: "codex" } }],
  ["openrouter", { runtimes: {} }, { defaultSelection: { instanceId: "pi" } }],
  [
    "example-plugin",
    { runtimes: {} },
    { defaultSelection: { instanceId: "pi" } },
  ],
  [undefined, { runtimes: {} }, { defaultSelection: { instanceId: "pi" } }],
  [
    "codex",
    { runtimes: { codex: OLD_RUNTIMES.codex } },
    {
      defaultSelection: { instanceId: "codex", ...CODEX_PICK },
      instanceDefaults: { codex: CODEX_PICK },
    },
  ],
  [
    "openrouter",
    { defaultRuntime: "claude", runtimes: {} },
    { defaultSelection: { instanceId: "claudeAgent" } },
  ],
  [
    "claude",
    {
      claudeApp: "/Applications/Sample.app",
      defaultRuntime: "codex",
      off: true,
      roleRuntimes: { main: "pi", siri: "claude" },
      runtimes: OLD_RUNTIMES,
      webSearch: ["exa"],
    },
    {
      defaultSelection: { instanceId: "codex", ...CODEX_PICK },
      instanceDefaults: { codex: CODEX_PICK, pi: PI_PICK },
      off: true,
      roleSelections: { main: { instanceId: "pi", ...PI_PICK } },
    },
  ],
  // Choices made since stand beside the old keys.
  [
    "codex",
    {
      defaultRuntime: "claude",
      defaultSelection: { instanceId: "codex" },
      instanceDefaults: { codex: { model: "newer-model" } },
      roleRuntimes: { main: "claude" },
      roleSelections: { main: { instanceId: "codex" } },
      runtimes: OLD_RUNTIMES,
    },
    {
      defaultSelection: { instanceId: "codex" },
      instanceDefaults: { codex: { model: "newer-model" }, pi: PI_PICK },
      roleSelections: { main: { instanceId: "codex" } },
    },
  ],
  ["codex", { runtimes: {}, setupProvider: "none" }, { setupProvider: "none" }],
])(
  "agents kept by runtime name until v0.12 become T3 selections, once: %s %j",
  (engine, agentService, expected) => {
    const dir = mkdtempSync(join(tmpdir(), "life-settings-"));
    const file = join(dir, "settings.json");
    try {
      writeFileSync(file, JSON.stringify({ agentService, engine }));
      expect(needsSettingsMigration(file)).toBe(true);
      const migrated = migrateSettingsFile(file, dir);
      const converted: Record<string, unknown> = migrated.settings;
      expect(converted.agentService).toEqual(expected);
      expect(converted.engine).toBe(engine);
      expect(readSettings(file)).toEqual(migrated.settings);
      expect(migrateSettingsFile(file, dir).changed).toBe(false);
      expect(readdirSync(dir)).toHaveLength(2);
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
);

test("drop a provider selection once, backing up the old file and preserving payment apps", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-payments-"));
  const file = join(dir, "settings.json");
  const payWith = [
    {
      app: { name: "Example", url: "https://example.test/pay" },
      currency: "EUR",
    },
  ];
  try {
    const old = JSON.stringify({
      payments: { backend: "other-bank", payWith },
    });
    writeFileSync(file, old);
    expect(migrateSettingsFile(file, dir).changed).toBe(true);
    expect(readSettings(file).payments).toEqual({ payWith });
    expect(migrateSettingsFile(file, dir).changed).toBe(false);
    expect(
      readdirSync(dir)
        .filter((name) => name !== "settings.json")
        .map((name) => readFileSync(join(dir, name), "utf8"))
    ).toEqual([old]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("phone.siri starts off on a new install and stays off on a second start", () => {
  const before = readSettings();
  try {
    rmSync(SETTINGS, { force: true });
    expect(readSettings(SETTINGS).phone?.siri).toBeUndefined();
    expect(migrateSettingsFile(SETTINGS).changed).toBe(false);

    setSettings({ engine: "claude" });
    expect(readSettings(SETTINGS).phone).toEqual({ siri: false });
    expect(migrateSettingsFile(SETTINGS).changed).toBe(false);
    expect(readSettings(SETTINGS).phone).toEqual({ siri: false });
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("existing settings without phone.siri migrate to on once with a dated backup, while explicit false stays", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-siri-"));
  const file = join(dir, "settings.json");
  try {
    const old = JSON.stringify({ engine: "claude" });
    writeFileSync(file, old);
    expect(needsSettingsMigration(file)).toBe(true);
    const first = migrateSettingsFile(file, dir);
    expect(first.changed).toBe(true);
    expect(first.settings.phone).toEqual({ siri: true });
    expect(readSettings(file).phone).toEqual({ siri: true });
    const backups = readdirSync(dir).filter((name) =>
      name.startsWith("settings.json.before-conversion-")
    );
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(dir, backups[0] ?? ""), "utf8")).toBe(old);

    expect(needsSettingsMigration(file)).toBe(false);
    expect(migrateSettingsFile(file, dir).changed).toBe(false);
    expect(
      readdirSync(dir).filter((name) =>
        name.startsWith("settings.json.before-conversion-")
      )
    ).toHaveLength(1);

    writeFileSync(
      file,
      JSON.stringify({ engine: "claude", phone: { siri: false } })
    );
    expect(needsSettingsMigration(file)).toBe(false);
    expect(migrateSettingsFile(file, dir).changed).toBe(false);
    expect(readSettings(file).phone).toEqual({ siri: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
