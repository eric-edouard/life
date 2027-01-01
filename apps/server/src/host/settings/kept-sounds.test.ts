import { afterEach, expect, test } from "bun:test";

import { listNotificationSounds } from "../../core/notification-sounds";
import type { Settings } from "../../core/settings";
import { readSettings, SETTINGS, writeSettings } from "../../core/settings";
import { readSettingsView } from "../setup/settings-view";
import { withKeptSounds } from "./kept-sounds";
import { changeSetting } from "./settings-gate";

const KEY = "phone.notificationSounds";
const BEFORE: Settings = readSettings();
afterEach(() => writeSettings(SETTINGS, BEFORE));

const set = async (value: unknown) =>
  await changeSetting(
    await withKeptSounds([{ key: KEY, value }], { canReadFiles: false }),
    "make them different",
    "spoken"
  );
const idOf = (name: string) =>
  listNotificationSounds().find((s) => s.name === name)?.id;

test("a kind's sound is set in words by name, kept by id, and listed for whoever picks", async () => {
  await set({ message: "drop", reminder: "default", request: null });
  const view = await readSettingsView({ key: KEY });
  expect(view.settings[0]).toMatchObject({
    isChanged: true,
    sounds: listNotificationSounds(),
    value: { message: idOf("Drop"), reminder: "default" },
  });
  expect(readSettings().phone?.notificationSounds).toEqual({
    message: idOf("Drop") ?? "",
    reminder: "default",
  });
  await set(null);
  expect(readSettings()).toStrictEqual(BEFORE);
});

test("an unknown kind or sound changes nothing", async () => {
  for (const value of [
    { doorbell: "Drop" },
    { message: "Trumpet" },
    { message: "/tmp/mine.wav" },
    { message: 3 },
  ]) {
    await set(value).then(
      () => expect.unreachable(),
      (error: unknown) => expect(String(error)).toContain("Not done")
    );
  }
  // The gate itself takes stored ids alone, whichever door skipped the step before it.
  await changeSetting(
    [{ key: KEY, value: { message: "Drop" } }],
    "x",
    "tap"
  ).then(
    () => expect.unreachable(),
    (error: unknown) => expect(String(error)).toContain("Not done")
  );
  expect(readSettings()).toStrictEqual(BEFORE);
});
