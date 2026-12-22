import { expect, test } from "bun:test";

import type { Settings } from "../../core/settings";
import {
  readSettings,
  SETTINGS,
  Settings as SettingsSchema,
  writeSettings,
} from "../../core/settings";
import { readSettingsView } from "../setup/settings-view";
import { changeSetting } from "./settings-gate";

const BEFORE: Settings = readSettings();

const set = (key: string, value: unknown): ReturnType<typeof changeSetting> =>
  changeSetting([{ key, value }], "test", "typed", { by: "tap" });

test("notification wording accepts sparse templates and rejects blank or unknown fields", () => {
  const valid = (notificationWording: unknown) =>
    SettingsSchema.safeParse({ phone: { notificationWording } }).success;
  expect(valid({ answer: { body: "Ready! {original}" } })).toBe(true);
  expect(valid({ draftReady: { title: "Reply ready" } })).toBe(true);
  expect(valid({ draftReady: { body: "Changed" } })).toBe(false);
  expect(valid({})).toBe(true);
  expect(valid({ answer: { title: "  " } })).toBe(false);
  expect(valid({ answer: { sound: "loud" } })).toBe(false);
  expect(valid({ other: {} })).toBe(false);
});

test("notification wording round trips through the settings editor and resets", async () => {
  try {
    const key = "phone.notificationWording";
    const value = { heard: { title: "Got it", body: "Heard {original}" } };
    await set(key, value);
    const view = await readSettingsView({ key });
    expect(view.settings[0]).toMatchObject({
      control: { kind: "page" },
      isChanged: true,
      key,
      value,
    });
    await set(key, null);
    expect(readSettings()).toStrictEqual(BEFORE);
  } finally {
    writeSettings(SETTINGS, BEFORE);
  }
});
