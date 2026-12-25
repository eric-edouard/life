import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_STATE_DIR } from "../../core/paths";
import { readSettingsView } from "../setup/settings-view";
import { changeSetting } from "./settings-gate";

const TEST_PLUGIN_ID = "settings-wire-test";
const pluginDir = join(LIFE_STATE_DIR, "plugins", TEST_PLUGIN_ID);
const pluginDataDir = join(LIFE_STATE_DIR, "plugin-data", TEST_PLUGIN_ID);

function installFixturePlugin(): void {
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      entry: "index.mjs",
      id: TEST_PLUGIN_ID,
      name: "Wire Test",
      settings: [
        {
          caption: "Sync interval in minutes.",
          default: 15,
          key: "interval",
          label: "Interval",
          type: "number",
        },
        {
          choices: ["low", "high"],
          default: "low",
          key: "level",
          label: "Level",
          type: "choice",
        },
      ],
    })
  );
  writeFileSync(join(pluginDir, "index.mjs"), "export default {};\n");
}

afterEach(() => {
  rmSync(pluginDir, { force: true, recursive: true });
  rmSync(pluginDataDir, { force: true, recursive: true });
});

describe("declarative plugin settings via readSettingsView & changeSetting", () => {
  test("exposes plugin settings under developer section, queries by key, writes via typed/tap, and refuses spoken/agent", async () => {
    installFixturePlugin();

    const bySection = await readSettingsView({ section: "developer" });
    const intervalRow = bySection.settings.find(
      (s) => s.key === `plugin.${TEST_PLUGIN_ID}.interval`
    );
    expect(intervalRow).toBeDefined();
    expect(intervalRow?.control).toEqual({ kind: "number" });
    expect(intervalRow?.value).toBe(15);
    expect(intervalRow?.isChanged).toBe(false);
    expect(intervalRow?.rules).toEqual(["typed"]);

    const byKey = await readSettingsView({
      key: `plugin.${TEST_PLUGIN_ID}.level`,
    });
    expect(byKey.settings).toHaveLength(1);
    expect(byKey.settings[0]?.control).toEqual({ kind: "pills" });
    expect(byKey.sections.map((s) => s.id)).toContain("developer");

    // Spoken and agent changes are refused by the "typed" rule.
    await expect(
      changeSetting(
        [{ key: `plugin.${TEST_PLUGIN_ID}.interval`, value: 30 }],
        "set interval to 30",
        "spoken"
      )
    ).rejects.toThrow(/changes only on typed words or a tap/);

    await expect(
      changeSetting(
        [{ key: `plugin.${TEST_PLUGIN_ID}.interval`, value: 30 }],
        "set interval to 30",
        "agent"
      )
    ).rejects.toThrow(/changes only on typed words or a tap/);

    // Tap / typed succeeds and persists.
    const written = await changeSetting(
      [{ key: `plugin.${TEST_PLUGIN_ID}.interval`, value: 30 }],
      "tap in Settings",
      "tap"
    );
    expect(written).toEqual([
      {
        default: 15,
        key: `plugin.${TEST_PLUGIN_ID}.interval`,
        value: 30,
      },
    ]);

    const afterWrite = await readSettingsView({
      key: `plugin.${TEST_PLUGIN_ID}.interval`,
    });
    expect(afterWrite.settings[0]?.value).toBe(30);
    expect(afterWrite.settings[0]?.isChanged).toBe(true);

    // Reset via null restores default.
    const reset = await changeSetting(
      [{ key: `plugin.${TEST_PLUGIN_ID}.interval`, value: null }],
      "reset in Settings",
      "tap"
    );
    expect(reset).toEqual([
      {
        default: 15,
        key: `plugin.${TEST_PLUGIN_ID}.interval`,
        value: 15,
      },
    ]);

    // All-or-nothing batch validation: an invalid second plugin change rejects and leaves the first unchanged.
    await expect(
      changeSetting(
        [
          { key: `plugin.${TEST_PLUGIN_ID}.interval`, value: 45 },
          { key: `plugin.${TEST_PLUGIN_ID}.interval`, value: "not-a-number" },
        ],
        "typed batch",
        "typed"
      )
    ).rejects.toThrow(/expects a number/);
    const afterBadBatch = await readSettingsView({
      key: `plugin.${TEST_PLUGIN_ID}.interval`,
    });
    expect(afterBadBatch.settings[0]?.value).toBe(15);
    expect(afterBadBatch.settings[0]?.isChanged).toBe(false);
  });
});
