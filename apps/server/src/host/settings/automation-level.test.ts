import { afterEach, expect, spyOn, test } from "bun:test";

import { rowsOf } from "../../core/jsonl";
import * as core from "../../core/settings";
import type { Settings } from "../../core/settings";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { readLedger } from "../../memory/ledger/read-ledger";
import { OwnerChange } from "../../records/owner-change";
import { expectWire } from "../../test-data/connector/wire-fixture";
import type { AutomationUndo } from "../../wire/settings/automation-level";
import * as todo from "../acts/change-todo-item";
import { OWNER_CHANGES } from "../health/owner-changes";
import { readSettingsView } from "../setup/settings-view";
import { changeSetting, changeSettingOf } from "./settings-gate";

// The automation level (`automationLevel`): four settings under one name, written through the gate like any other.

const BEFORE: Settings = readSettings();
const REQUESTED = "2026-12-01T08:00:00.000Z";
const SELECTION = { instanceId: "codex", model: "sample" };

afterEach(async () => {
  writeSettings(SETTINGS, BEFORE);
  if (todo.autoAddOffOf(readLedger()) === undefined) {
    await todo.setAutoAdd(false, "test over");
  }
});

const tap = (value: unknown, confirmed = true) =>
  changeSetting(
    [{ key: "automationLevel", value }],
    "his tap in his app",
    "tap",
    confirmed ? { by: "tap" } : undefined
  );
const automation = async () =>
  (await readSettingsView({ section: "agents" })).automation;
const level = async () => (await automation())?.level;
const isAutoAddOn = () => todo.autoAddOffOf(readLedger()) === undefined;
const grants = () => readLedger().filter((a) => a.kind === "auto_add");
/** Agents on, "Only what I ask for" on, the rest off: "Only when asked". */
const waiting = () => {
  setSettings({
    agentService: {
      defaultSelection: SELECTION,
      requestedWorkSince: REQUESTED,
    },
  });
};

test("a level writes only the parts that differ and says which it was, custom when none match", async () => {
  waiting();
  expect(await level()).toBe("wait");
  const changesBefore = rowsOf(OWNER_CHANGES, OwnerChange).length;
  const [row, ...parts] = await tap("ask");
  expect(row).toMatchObject({
    default: "ask",
    key: "automationLevel",
    value: "ask",
  });
  expect(parts.map((p) => p.key)).toStrictEqual([
    "agentService.requestedWorkSince",
    "messaging.agentReplies",
  ]);
  expect(await level()).toBe("ask");
  expect(readSettings().agentService?.defaultSelection).toEqual(SELECTION);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).length).toBe(changesBefore + 2);
  expect(grants()).toHaveLength(0);

  // The level that already stands writes nothing and offers no Undo.
  const [same, ...none] = await tap("ask", false);
  expect(same).not.toHaveProperty("undo");
  expect(none).toHaveLength(0);
  expect(rowsOf(OWNER_CHANGES, OwnerChange).length).toBe(changesBefore + 2);

  await changeSetting(
    [{ key: "messaging.agentReplies", value: false }],
    "test",
    "tap"
  );
  expect(await level()).toBe("custom");
});

test("nothing is written when one part is refused: no confirm, spoken words, another setting beside it, an unknown level", async () => {
  waiting();
  const stored = readSettings();
  const lines = readLedger().length;
  await expect(tap("small", false)).rejects.toThrow("Are you sure?");
  await expect(
    changeSetting(
      [{ key: "automationLevel", value: "small" }],
      "do small things for me",
      "spoken",
      { by: "tap" }
    )
  ).rejects.toThrow("typed words or a tap");
  await expect(
    changeSetting(
      [
        { key: "automationLevel", value: "ask" },
        { key: "budget.monthlyUsd", value: 9 },
      ],
      "test",
      "tap",
      { by: "tap" }
    )
  ).rejects.toThrow("change it alone");
  await expect(tap("everything")).rejects.toThrow("wait, ask, small");
  expect(readSettings()).toStrictEqual(stored);
  expect(readLedger()).toHaveLength(lines);
});

test("the ledger goes first, and a settings write that fails after it puts it back, or names what it couldn't", async () => {
  waiting();
  const stored = readSettings();
  const failing = spyOn(core, "setSettings").mockImplementation(() => {
    throw new Error("disk full");
  });
  try {
    await expect(tap("small")).rejects.toThrow("disk full");
    expect(
      grants()
        .slice(-2)
        .map((a) => a.after.on)
    ).toStrictEqual([true, false]);
    expect(isAutoAddOn()).toBe(false);
    expect(readSettings()).toStrictEqual(stored);

    const write = todo.setAutoAdd;
    let calls = 0;
    const stuck = spyOn(todo, "setAutoAdd").mockImplementation((on, said) => {
      calls += 1;
      return calls === 1
        ? write(on, said)
        : Promise.reject(new Error("disk full"));
    });
    try {
      await expect(tap("small")).rejects.toThrow(
        "Only partly done: `autoAdd` is now on, and nothing else changed"
      );
    } finally {
      stuck.mockRestore();
    }
  } finally {
    failing.mockRestore();
  }
});

test("without a to-do app, auto-add is left out of the match and the write, and the read says so", async () => {
  waiting();
  setSettings({ todoList: null });
  await tap("small");
  expect(grants().at(-1)?.after.on).not.toBe(true);
  // "Asks first" and "Does small tasks" differ by auto-add alone, so the first one matching stands.
  expect(await automation()).toMatchObject({
    level: "ask",
    needsTodoApp: true,
  });
});

test("Undo puts back the exact earlier values, the requests-only start and what it replaced included, and nothing chosen since", async () => {
  const initiative = {
    requestedSince: "2026-11-01T08:00:00.000Z",
    since: "2026-11-20T08:00:00.000Z",
  };
  setSettings({
    agentService: { defaultSelection: SELECTION, initiative },
  });
  const [toWait] = await tap("wait");
  expect(readSettings().agentService).not.toHaveProperty("initiative");
  setSettings((now) => ({
    agentService: { ...now.agentService, keepAwake: false },
  }));
  const undone = await tap({ undo: toWait?.undo }, false);
  expect(undone[0]).not.toHaveProperty("undo");
  expect(readSettings().agentService).toStrictEqual({
    defaultSelection: SELECTION,
    initiative,
    keepAwake: false,
  });

  waiting();
  const [toSmall] = await tap("small");
  expect(isAutoAddOn()).toBe(true);
  await tap({ undo: toSmall?.undo }, false);
  expect(isAutoAddOn()).toBe(false);
  expect(readSettings().agentService).toStrictEqual({
    defaultSelection: SELECTION,
    requestedWorkSince: REQUESTED,
  });
  expect(readSettings().messaging.agentReplies).toBe(false);

  // Agents never set up: never set again.
  setSettings({ agentService: null });
  const [first] = await tap("ask");
  await tap({ undo: first?.undo }, false);
  expect(readSettings()).not.toHaveProperty("agentService");
});

test("Undo is his tap alone, and takes only what a level touches", async () => {
  waiting();
  const undo: AutomationUndo = { agentService: { off: true }, level: "wait" };
  await expect(
    changeSettingOf(
      [{ key: "automationLevel", value: { undo } }],
      "undo it",
      "typed",
      { by: "yes-flag" }
    )
  ).rejects.toThrow("only his tap");
  await expect(
    tap({
      undo: { agentService: { defaultSelection: SELECTION }, level: "wait" },
    })
  ).rejects.toThrow("Not done");
  expect(readSettings().agentService?.off).toBeUndefined();
});

test("a stale Undo is refused, changing nothing: agents he turned off since stay off, and so does any other part", async () => {
  // Agents on, working by themselves; then "Only when asked", then agents off.
  setSettings({ agentService: { defaultSelection: SELECTION } });
  const [toWait] = await tap("wait");
  await changeSetting([{ key: "agentService", value: false }], "test", "tap", {
    by: "tap",
  });
  const stored = readSettings();
  await expect(tap({ undo: toWait?.undo }, false)).rejects.toThrow(
    "your settings changed since"
  );
  expect(readSettings()).toStrictEqual(stored);
  expect(readSettings().agentService?.off).toBe(true);

  // A part the change itself didn't move counts too, auto-add in the ledger included.
  for (const key of [
    "messaging.agentReplies",
    "agentService.requestedWorkSince",
    "autoAdd",
  ]) {
    waiting();
    setSettings({ messaging: { ...BEFORE.messaging, agentReplies: false } });
    await todo.setAutoAdd(false, "test");
    const [to] = await tap("small");
    await changeSetting(
      [{ key, value: key === "agentService.requestedWorkSince" }],
      "test",
      "tap",
      { by: "tap" }
    );
    const now = readSettings();
    await expect(tap({ undo: to?.undo }, false), key).rejects.toThrow(
      "your settings changed since"
    );
    expect(readSettings(), key).toStrictEqual(now);
  }
});

test("Undo after the to-do app was removed turns auto-add off again, and says so when it can't turn it on", async () => {
  waiting();
  // Auto-add alone moved: "Asks first" to "Does small tasks", then the app removed.
  await tap("ask");
  const [toSmall] = await tap("small");
  setSettings({ todoList: null });
  expect(await level()).toBe("small");
  const [undone] = await tap({ undo: toSmall?.undo }, false);
  expect(undone).toMatchObject({ value: "ask" });
  expect(undone).not.toHaveProperty("note");
  expect(isAutoAddOn()).toBe(false);

  // The other way round: everything else goes back, auto-add stays off, and the answer says it.
  writeSettings(SETTINGS, BEFORE);
  waiting();
  await todo.setAutoAdd(true, "test");
  const [toAsk] = await tap("ask");
  expect(isAutoAddOn()).toBe(false);
  setSettings({ todoList: null });
  const [back] = await tap({ undo: toAsk?.undo }, false);
  expect(back?.note).toContain("stays off: connect a to-do app");
  expect(isAutoAddOn()).toBe(false);
  expect(readSettings().agentService?.requestedWorkSince).toBe(REQUESTED);
  expect(await level()).toBe("wait");
});

test("a level that wants auto-add off turns it off without a to-do app too", async () => {
  waiting();
  await todo.setAutoAdd(true, "test");
  setSettings({ todoList: null });
  await tap("wait");
  expect(isAutoAddOn()).toBe(false);
});

test("the read names each level, its parts and whether it asks first; the write's answer carries its Undo", async () => {
  waiting();
  const view = await automation();
  expect(
    view?.levels.map((l) => [l.id, l.label, l.needsConfirm])
  ).toStrictEqual([
    ["wait", "Only when asked", false],
    ["ask", "Asks first", true],
    ["small", "Does small tasks", true],
  ]);
  expectWire("read_settings_automation", view, true);
  expectWire("change_setting_automation_level", await tap("small"), true);
  expect(
    (await readSettingsView({ section: "messaging" })).automation
  ).toBeUndefined();
});
