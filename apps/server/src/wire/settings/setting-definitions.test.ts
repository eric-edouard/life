import { expect, test } from "bun:test";

import { Settings } from "../../core/settings-schema";
import { SOURCE_NAMES } from "../../core/source-name";
import {
  controlOf,
  SETTING_DEFINITIONS,
  storedAt,
} from "./setting-definitions";
import ROWS from "./setting-rows.json";

test("messaging-defaults-in-schema: the schema alone yields every messaging default, and no row repeats one it holds", () => {
  const empty = Settings.parse({});
  expect(empty.messaging).toEqual({
    agentReplies: false,
    groupNotifications: "all",
    messageNotifications: {},
    readReceipts: {},
    typing: {},
  });
  const messaging = SETTING_DEFINITIONS.filter((d) =>
    d.key.startsWith("messaging.")
  );
  expect(messaging.map((d) => d.key)).toEqual([
    "messaging.agentReplies",
    "messaging.readReceipts",
    "messaging.typing",
    "messaging.messageNotifications",
    "messaging.groupNotifications",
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

test("sources and memory.hiddenSources stay multi controls with all built-in options", () => {
  const expected = [...SOURCE_NAMES].toSorted((a, b) => a.localeCompare(b));
  for (const key of ["sources", "memory.hiddenSources"] as const) {
    const def = SETTING_DEFINITIONS.find((d) => d.key === key);
    if (!def) {
      throw new Error(`missing setting definition: ${key}`);
    }
    const control = controlOf(def);
    expect(control.kind).toBe("multi");
    const options =
      control.kind === "multi"
        ? control.options.map(String).toSorted((a, b) => a.localeCompare(b))
        : [];
    expect(options).toEqual(expected);
  }
});
