import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AURA } from "./aura-fixture";
import {
  changeSetting,
  readBackfillEngine,
  readSettings,
  rereadSettings,
  SETTINGS,
  SettingChange,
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
    sources: [],
  });
  writeFileSync(path, '{"engine": "co');
  expect(() => readSettings(path)).toThrow();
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

test("his change_setting writes the monthly amount and keeps every other part; nothing else, and no amount of zero, is taken", () => {
  const before = readSettings();
  try {
    expect(changeSetting({ monthlyUsd: 40 }, "test").budget).toEqual({
      monthlyUsd: 40,
    });
    const { budget, ...rest } = readSettings();
    expect(budget).toEqual({ monthlyUsd: 40 });
    expect(rest).toEqual(before);
  } finally {
    setSettings({ budget: null });
  }
  expect(SettingChange.safeParse({ monthlyUsd: 0 }).success).toBe(false);
  expect(
    SettingChange.safeParse({ engine: "codex", monthlyUsd: 5 }).success
  ).toBe(false);
});

test("his halo settings are saved whole beside his amount; a value past its safe range, a light that ends before it peaks, an unknown knob or an empty change is refused", () => {
  const before = readSettings();
  try {
    expect(changeSetting({ aura: AURA }, "test").aura).toEqual(AURA);
    // A change of the amount keeps the aura.
    expect(changeSetting({ monthlyUsd: 40 }, "test").aura).toEqual(AURA);
    const { aura, budget, ...rest } = readSettings();
    expect(aura).toEqual(AURA);
    expect(rest).toEqual(before);
  } finally {
    setSettings({ aura: null, budget: null });
  }
  const refused = (aura: unknown) =>
    expect(SettingChange.safeParse({ aura }).success).toBe(false);
  refused({ ...AURA, line: { opacity: 1, width: 9 } });
  refused({ ...AURA, arc: { ...AURA.arc, peak: 0.5 } });
  refused({ ...AURA, colour: 10 });
  refused({ ...AURA, wobble: 1 });
  refused({ ...AURA, states: { ...AURA.states, still: undefined } });
  expect(() => changeSetting({}, "test")).toThrow("Not done");
});

test("his word sets the day the backfill reads from, a real local day, or stops it; the backfill runs on his engine unless he names another", () => {
  const before = readSettings();
  try {
    expect(
      changeSetting({ backfillFrom: "2021-03-04" }, "test").backfillFrom
    ).toBe("2021-03-04");
    // His word stops it: no day, no backfill.
    expect(
      changeSetting({ backfillFrom: null }, "test").backfillFrom
    ).toBeNull();
    expect(readSettings().backfillFrom).toBeUndefined();
    setSettings({ backfillEngine: "openrouter", engine: "claude" });
    expect(readBackfillEngine()).toBe("openrouter");
    setSettings({ backfillEngine: null });
    expect(readBackfillEngine()).toBe("claude");
  } finally {
    setSettings({
      backfillEngine: null,
      backfillFrom: null,
      engine: before.engine ?? null,
    });
  }
  expect(readSettings().backfillFrom).toBeUndefined();
  expect(SettingChange.safeParse({ backfillFrom: "2021-02-30" }).success).toBe(
    false
  );
});

test("his word sets the apps he pays with, the whole list, keeping his payments' source; an http link or a payer outside his directory's refs is refused", () => {
  const before = readSettings();
  const payWith = [
    {
      app: { name: "Test Bank", url: "https://bank.example.com/open" },
      currency: "EUR",
      payer: "project:shop",
    },
  ];
  try {
    expect(changeSetting({ payWith }, "test").payWith).toEqual(payWith);
    const { payments, ...rest } = readSettings();
    expect(payments).toEqual({ ...before.payments, payWith });
    expect(rest).toEqual(before);
  } finally {
    setSettings({ payments: before.payments ?? null });
  }
  const refused = (entry: object) =>
    expect(
      SettingChange.safeParse({ payWith: [{ ...payWith[0], ...entry }] })
        .success
    ).toBe(false);
  refused({ app: { name: "Test Bank", url: "http://bank.example.com" } });
  refused({ payer: "Shop Ltd" });
  refused({ currency: "euro" });
});

test("a process that outlives a settings change reads the file again after rereadSettings", () => {
  const before = readSettings();
  try {
    setSettings({ engine: "claude" });
    // The file changes behind this process's back, as setup's own `init` process changes it.
    writeSettings(SETTINGS, { ...readSettings(), engine: "codex" });
    expect(settings().engine).toBe("claude");
    rereadSettings();
    expect(settings().engine).toBe("codex");
  } finally {
    setSettings({ engine: before.engine ?? null });
    rereadSettings();
  }
});
