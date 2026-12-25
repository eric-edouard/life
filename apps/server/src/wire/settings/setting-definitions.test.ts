import { expect, test } from "bun:test";

import { Settings } from "../../core/settings-schema";
import { SETTING_DEFINITIONS, storedAt } from "./setting-definitions";
import ROWS from "./setting-rows.json";

test("messaging-defaults-in-schema: the schema alone yields every messaging default, and no row repeats one it holds", () => {
  const empty = Settings.parse({});
  expect(empty.messaging).toEqual({
    agentReplies: false,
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
