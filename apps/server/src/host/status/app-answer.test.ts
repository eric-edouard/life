import { describe, expect, it, test } from "bun:test";
import { readSettings, setSettings } from "../../core/settings";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { appAnswer, setupCatalogOf } from "./app-answer";

test("`life app`'s answer, as Life.app decodes it (its LifeAppWireTests read this fixture), the local key masked", () => {
  const answer = appAnswer();
  expectWire("life_app", {
    ...answer,
    setup: setupCatalogOf(true),
    status: { ...answer.status, key: "local-key" },
  });
});

test("update-checks-off-reaches-life-app: his `updateChecks: false` turns Sparkle's checks off, `openAtLogin: false` Life's opening at login; absent, both are on", () => {
  const { openAtLogin, updateChecks } = readSettings();
  try {
    setSettings({ openAtLogin: false, updateChecks: false });
    expect(appAnswer()).toMatchObject({
      openAtLogin: false,
      updateChecks: false,
    });
    setSettings({ openAtLogin: null, updateChecks: null });
    expect(appAnswer()).toMatchObject({
      openAtLogin: true,
      updateChecks: true,
    });
  } finally {
    setSettings({
      openAtLogin: openAtLogin ?? null,
      updateChecks: updateChecks ?? null,
    });
  }
});

describe("codex parity", () => {
  it("codex-setup-installed: offer Codex only with its own CLI", () => {
    expect(setupCatalogOf(false).aiPicks.map((p) => p.id)).toStrictEqual([
      "claude",
      "openrouter",
      "both",
    ]);
    expect(setupCatalogOf(true).aiPicks.map((p) => p.id)).toContain("codex");
  });
});
