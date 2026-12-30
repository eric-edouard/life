import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_STATE_DIR } from "../../core/paths";
import {
  readPluginState,
  setPluginEnabled,
  setPluginPendingApproval,
} from "../../plugins/plugin-state";
import { readSettingsView } from "../setup/settings-view";
import { changeSetting } from "./settings-gate";

const ACCENT = ["#", "8A", "B4", "F8"].join("");

const TEST_PLUGIN_ID = "settings-wire-test";
const pluginDir = join(LIFE_STATE_DIR, "plugins", TEST_PLUGIN_ID);
const pluginDataDir = join(LIFE_STATE_DIR, "plugin-data", TEST_PLUGIN_ID);

function installFixturePlugin(): void {
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      capabilities: ["tools"],
      command: ["bun", "index.mjs"],
      description: "Test plugin for settings wire.",
      appearance: { accent: ACCENT, symbol: "wave" },
      id: TEST_PLUGIN_ID,
      name: "Wire Test",
      permissions: { memoryRead: ["messages"] },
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

afterEach(async () => {
  await setPluginEnabled(TEST_PLUGIN_ID, true);
  rmSync(pluginDir, { force: true, recursive: true });
  rmSync(pluginDataDir, { force: true, recursive: true });
});

describe("declarative plugin settings via readSettingsView & changeSetting", () => {
  test("exposes plugin settings under plugins section, queries by key, writes via typed/tap, and refuses spoken/agent and pendingApproval enable", async () => {
    installFixturePlugin();

    // A folder dropped directly in plugins/ starts disabled and needs approval.
    const beforeApproval = await readSettingsView({ section: "plugins" });
    const droppedRow = beforeApproval.settings.find(
      (s) => s.key === `plugin.${TEST_PLUGIN_ID}._enabled`
    );
    expect(droppedRow?.control).toEqual({ kind: "switch" });
    expect(droppedRow?.value).toBe(false);
    expect(droppedRow?.rules).toEqual(["typed", "confirm"]);
    expect(
      beforeApproval.plugins?.find((p) => p.id === TEST_PLUGIN_ID)
    ).toMatchObject({
      isEnabled: false,
      needsApproval: true,
    });

    // Unconfirmed typed (e.g. external assistant) cannot turn a plugin on, even with acceptsRetention.
    await expect(
      changeSetting(
        [{ key: `plugin.${TEST_PLUGIN_ID}._enabled`, value: true }],
        "turn on wire test",
        "typed"
      )
    ).rejects.toThrow(/needs your confirmation/);
    // Unconfirmed tap cannot turn a plugin on either (with or without acceptsRetention).
    await expect(
      changeSetting(
        [{ key: `plugin.${TEST_PLUGIN_ID}._enabled`, value: true }],
        "tap in Settings",
        "tap"
      )
    ).rejects.toThrow(/needs your confirmation/);
    await expect(
      changeSetting(
        [{ key: `plugin.${TEST_PLUGIN_ID}._enabled`, value: true }],
        "tap in Settings",
        "tap",
        undefined,
        undefined,
        "2026-12-29",
        true
      )
    ).rejects.toThrow(/Not done/);

    // Confirmed tap in Settings turns the plugin on.
    await changeSetting(
      [{ key: `plugin.${TEST_PLUGIN_ID}._enabled`, value: true }],
      "tap in Settings",
      "tap",
      { by: "tap" }
    );

    const bySection = await readSettingsView({ section: "plugins" });
    expect(bySection.plugins).toContainEqual({
      appearance: { accent: ACCENT, symbol: "wave" },
      capabilities: ["tools"],
      description: "Test plugin for settings wire.",
      id: TEST_PLUGIN_ID,
      isEnabled: true,
      isPendingApproval: false,
      name: "Wire Test",
      reads: ["messages"],
    });
    const enabledRow = bySection.settings.find(
      (s) => s.key === `plugin.${TEST_PLUGIN_ID}._enabled`
    );
    expect(enabledRow?.control).toEqual({ kind: "switch" });
    expect(enabledRow?.value).toBe(true);
    expect(
      bySection.plugins?.find((p) => p.id === TEST_PLUGIN_ID)?.isEnabled
    ).toBe(true);
    const chatsRow = bySection.settings.find(
      (s) => s.key === `plugin.${TEST_PLUGIN_ID}._chats`
    );
    expect(chatsRow?.control).toEqual({ kind: "text" });
    expect(chatsRow?.value).toBeNull();
    const intervalRow = bySection.settings.find(
      (s) => s.key === `plugin.${TEST_PLUGIN_ID}.interval`
    );
    expect(intervalRow).toBeDefined();
    expect(intervalRow?.control).toEqual({ kind: "number" });
    expect(intervalRow?.value).toBe(15);
    expect(intervalRow?.isChanged).toBe(false);
    expect(intervalRow?.rules).toEqual(["typed"]);

    // Plugin settings are no longer under developer.
    const devSection = await readSettingsView({ section: "developer" });
    expect(
      devSection.settings.some((s) =>
        s.key.startsWith(`plugin.${TEST_PLUGIN_ID}.`)
      )
    ).toBe(false);

    const byKey = await readSettingsView({
      key: `plugin.${TEST_PLUGIN_ID}.level`,
    });
    expect(byKey.settings).toHaveLength(1);
    expect(byKey.settings[0]?.control).toEqual({ kind: "pills" });
    expect(byKey.sections.map((s) => s.id)).toContain("plugins");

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
        [{ key: `plugin.${TEST_PLUGIN_ID}._enabled`, value: false }],
        "disable plugin",
        "agent"
      )
    ).rejects.toThrow(/changes only on typed words or a tap/);

    // Tap / typed succeeds for manifest settings, _chats, and _enabled.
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

    const chatsWritten = await changeSetting(
      [{ key: `plugin.${TEST_PLUGIN_ID}._chats`, value: "wa:123, tg:456" }],
      "tap in Settings",
      "tap"
    );
    expect(chatsWritten).toEqual([
      {
        default: null,
        key: `plugin.${TEST_PLUGIN_ID}._chats`,
        value: "wa:123, tg:456",
      },
    ]);

    // Disable via tap works without confirmation, and resetting _enabled to null stays disabled (false).
    await changeSetting(
      [{ key: `plugin.${TEST_PLUGIN_ID}._enabled`, value: false }],
      "tap in Settings",
      "tap"
    );
    const whileDisabled = await readSettingsView({
      key: `plugin.${TEST_PLUGIN_ID}._enabled`,
    });
    expect(whileDisabled.settings[0]?.value).toBe(false);
    await changeSetting(
      [{ key: `plugin.${TEST_PLUGIN_ID}._enabled`, value: null }],
      "reset in Settings",
      "tap"
    );
    expect(
      (
        await readSettingsView({
          key: `plugin.${TEST_PLUGIN_ID}._enabled`,
        })
      ).settings[0]?.value
    ).toBe(false);

    // Enabling while pendingApproval is strictly refused even when confirmed.
    setPluginPendingApproval(
      TEST_PLUGIN_ID,
      "req_wire_1",
      "2026-12-26T00:00:00Z",
      undefined,
      readPluginState().installs?.[TEST_PLUGIN_ID]
    );
    await expect(
      changeSetting(
        [{ key: `plugin.${TEST_PLUGIN_ID}._enabled`, value: true }],
        "tap in Settings",
        "tap",
        { by: "tap" }
      )
    ).rejects.toThrow(/pending approval/);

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
