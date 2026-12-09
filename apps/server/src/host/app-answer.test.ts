import { expect, test } from "bun:test";
import { readSettings, setSettings } from "../core/settings";
import { expectWire } from "../test-data/connector/wire-fixture";
import { appAnswer } from "./app-answer";

test("`life app`'s answer, as Life.app decodes it (its LifeAppWireTests read this fixture), the local key masked", () => {
  const answer = appAnswer();
  expectWire("life_app", {
    ...answer,
    status: { ...answer.status, key: "local-key" },
  });
});

test("update-checks-off-reaches-life-app: his `updateChecks: false` turns Sparkle's checks off; absent, they are on", () => {
  const before = readSettings().updateChecks;
  try {
    setSettings({ updateChecks: false });
    expect(appAnswer().updateChecks).toBe(false);
    setSettings({ updateChecks: null });
    expect(appAnswer().updateChecks).toBe(true);
  } finally {
    setSettings({ updateChecks: before ?? null });
  }
});
