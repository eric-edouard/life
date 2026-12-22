import { afterEach, expect, test } from "bun:test";

import {
  readSettings,
  SETTINGS,
  settings,
  writeSettings,
} from "../../../core/settings";
import { overviewActions } from "./overview-actions";

// What a press does when another is still under way. Every action's own effect is in `overview-page.test.ts`.

const BEFORE = readSettings();
afterEach(() => writeSettings(SETTINGS, BEFORE));

test("two sources turned on at once are both on", async () => {
  writeSettings(SETTINGS, { ...BEFORE, sources: [] });
  const press = overviewActions({
    onMutate: undefined,
    // The settings command: it writes the whole list it was given, after a while.
    run: async ([, , , value = ""]) => {
      await Bun.sleep(20);
      writeSettings(SETTINGS, {
        ...BEFORE,
        sources: JSON.parse(value) as unknown,
      });
      return { code: 0 };
    },
    whatsapp: undefined,
  });
  const turnOn = (integration: string) =>
    press({ integration, kind: "turn_on" }, new AbortController().signal);
  expect(
    await Promise.all([turnOn("source:gmail"), turnOn("source:voice")])
  ).toEqual([{}, {}]);
  expect(settings().sources).toEqual(["gmail", "voice"]);
});
