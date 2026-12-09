import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Preferences } from "./preferences";
import { SETTING_DEFINITIONS, storedAt } from "./setting-definitions";
import ROWS from "./setting-rows.json";
import {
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
    messaging: { readReceipts: {}, typing: {} },
    sources: [],
  });
  writeFileSync(path, '{"engine": "co');
  expect(() => readSettings(path)).toThrow();
});

// asks-answerer-retired (9 Dec 2026): a settings file still naming the retired asks answerer parses, the key dropped.
test("asks-answerer-retired: a stored `desk.asksAnsweredBy` is dropped at the read, never refused", () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-settings-")), "s.json");
  writeFileSync(
    path,
    JSON.stringify({ desk: { asksAnsweredBy: "t3-test", runtimes: {} } })
  );
  expect(readSettings(path).desk).toEqual({ runtimes: {} });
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

test("the historical GitHub allowlist remains readable in settings", () => {
  expect(Settings.parse({ githubRepos: ["acme/app"] }).githubRepos).toEqual([
    "acme/app",
  ]);
});

test("a settings file that still holds a retired key (the hand-out pace, the relationship reads) parses, without it", () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-settings-")), "s.json");
  writeFileSync(
    path,
    JSON.stringify({
      desk: { handOut: { aDay: 3, cardsWaiting: 5 } },
      personal: { personas: {}, relationshipReads: {} },
    })
  );
  const read = readSettings(path);
  expect(read.desk).toEqual({ runtimes: {} });
  expect(read.personal).toEqual({ personas: {} });
});

test("dropping retired keys never mends a malformed file: a non-object part is still refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-settings-"));
  for (const [i, bad] of [{ desk: true }, { personal: [] }, []].entries()) {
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
    "minInterruptImpact",
    "ownPromiseWaitHours",
    "urgentWithinHours",
    "wakeSettleSeconds",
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

test("voice's own backup switch is retired: an older file's `voice.backups` is dropped at read", () => {
  const path = join(mkdtempSync(join(tmpdir(), "life-settings-")), "s.json");
  writeFileSync(
    path,
    JSON.stringify({ voice: { backups: true, speakers: false } })
  );
  expect(readSettings(path).voice).toEqual({ speakers: false });
});

// messaging-defaults-in-schema (owner, 9 Dec 2026): every key of the messaging block keeps its default in the schema alone.
test("messaging-defaults-in-schema: the schema alone yields every messaging default, and no row repeats one it holds", () => {
  const empty = Settings.parse({});
  expect(empty.messaging).toEqual({ readReceipts: {}, typing: {} });
  const messaging = SETTING_DEFINITIONS.filter((d) =>
    d.key.startsWith("messaging.")
  );
  expect(messaging.map((d) => d.key)).toEqual([
    "messaging.readReceipts",
    "messaging.typing",
  ]);
  for (const d of messaging) {
    expect([d.key, d.default]).toEqual([d.key, storedAt(empty, d.key)]);
  }
  const repeated = ROWS.filter(
    (r) =>
      "default" in r &&
      JSON.stringify(r.default) === JSON.stringify(storedAt(empty, r.key))
  ).map((r) => r.key);
  expect(repeated).toEqual([]);
});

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
