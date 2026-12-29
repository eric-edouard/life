import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PluginManifest } from "./contract";
import { closePlugins, loadPlugins } from "./loader";
import {
  listPluginSettingRows,
  listSettingsPlugins,
  preparePluginSettingChange,
} from "./plugin-settings";
import {
  findEnabledLiveVoicePlugin,
  installPluginFromDir,
  setPluginEnabled,
} from "./plugin-state";

const ACCENT = ["#", "8A", "B4", "F8"].join("");

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "life-lv-cap-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  closePlugins();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { force: true, recursive: true });
  }
});

describe("live_voice capability, settings and loader rules", () => {
  test("manifest enforces live_voice exclusivity and voice setting scoping", () => {
    expect(
      PluginManifest.parse({
        appearance: { accent: ACCENT, symbol: "wave" },
        capabilities: ["live_voice"],
        command: ["bun", "plugin.mjs"],
        description: "Talk with Life out loud.",
        id: "gemini-live",
        name: "Gemini Live",
        permissions: {
          network: ["generativelanguage.googleapis.com"],
          secrets: ["GEMINI_API_KEY"],
        },
        settings: [
          { default: "aoede", key: "voice", label: "Voice", type: "voice" },
        ],
      }).id
    ).toBe("gemini-live");

    // Refuses mixing live_voice with other capabilities, events, memoryRead, or chat.
    expect(() =>
      PluginManifest.parse({
        capabilities: ["live_voice", "tools"],
        command: ["bun", "plugin.mjs"],
        id: "bad-cap",
        name: "Bad",
      })
    ).toThrow(/live_voice/);
    expect(() =>
      PluginManifest.parse({
        capabilities: ["live_voice"],
        command: ["bun", "plugin.mjs"],
        events: ["message.received"],
        id: "bad-ev",
        name: "Bad",
      })
    ).toThrow(/live_voice/);
    expect(() =>
      PluginManifest.parse({
        capabilities: ["live_voice"],
        command: ["bun", "plugin.mjs"],
        id: "bad-mem",
        name: "Bad",
        permissions: { memoryRead: ["messages"] },
      })
    ).toThrow(/live_voice/);

    // Refuses voice setting type without live_voice capability.
    expect(() =>
      PluginManifest.parse({
        capabilities: ["tools"],
        command: ["bun", "plugin.mjs"],
        id: "bad-voice-setting",
        name: "Bad",
        settings: [{ key: "voice", label: "Voice", type: "voice" }],
      })
    ).toThrow(/voice/);
  });

  test("only one live_voice plugin may be enabled at a time, loader never starts it, and settings omit Allowed chats", async () => {
    const pluginsDir = makeTempDir();
    const dataRoot = makeTempDir();
    const markerFile = join(makeTempDir(), "started");

    const makePlugin = (id: string, name: string) => {
      const src = makeTempDir();
      writeFileSync(
        join(src, "plugin.json"),
        JSON.stringify({
          appearance: { accent: ACCENT, symbol: "wave" },
          capabilities: ["live_voice"],
          command: ["bun", "index.mjs"],
          description: `${name} voice.`,
          id,
          name,
          settings: [
            { default: "aoede", key: "voice", label: "Voice", type: "voice" },
          ],
        })
      );
      writeFileSync(
        join(src, "index.mjs"),
        `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(markerFile)}, "ran");\n`
      );
      return src;
    };

    const first = installPluginFromDir(makePlugin("voice-one", "Voice One"), {
      dir: pluginsDir,
      enabled: true,
    });
    expect(first.id).toBe("voice-one");
    expect(findEnabledLiveVoicePlugin(pluginsDir)?.id).toBe("voice-one");

    // Second live_voice plugin cannot install enabled while first is on.
    const secondSrc = makePlugin("voice-two", "Voice Two");
    expect(() =>
      installPluginFromDir(secondSrc, { dir: pluginsDir, enabled: true })
    ).toThrow(/Turn off the other live voice plugin first/);

    // Installing disabled works, enabling while first is on fails.
    installPluginFromDir(secondSrc, { dir: pluginsDir, enabled: false });
    await expect(
      setPluginEnabled("voice-two", true, pluginsDir)
    ).rejects.toThrow(/Turn off the other live voice plugin first/);

    // Loader never executes the live_voice plugin.
    const loaded = await loadPlugins(pluginsDir);
    expect(loaded.loaded).toContain("voice-one");
    expect(existsSync(markerFile)).toBe(false);

    // Settings rows: voice control is { kind: "voice" }, no _chats row.
    const rows = listPluginSettingRows(pluginsDir, dataRoot);
    expect(
      rows.find((r) => r.key === "plugin.voice-one.voice")?.control
    ).toEqual({ kind: "voice" });
    expect(rows.some((r) => r.key === "plugin.voice-one._chats")).toBe(false);
    expect(() =>
      preparePluginSettingChange(
        "plugin.voice-one._chats",
        "wa:1",
        pluginsDir,
        dataRoot
      )
    ).toThrow(/no setting/);

    // read_settings.plugins summary includes appearance, capabilities, and description.
    expect(listSettingsPlugins(pluginsDir)).toEqual([
      {
        appearance: { accent: ACCENT, symbol: "wave" },
        capabilities: ["live_voice"],
        description: "Voice One voice.",
        id: "voice-one",
        isEnabled: true,
        isPendingApproval: false,
        name: "Voice One",
      },
      {
        appearance: { accent: ACCENT, symbol: "wave" },
        capabilities: ["live_voice"],
        description: "Voice Two voice.",
        id: "voice-two",
        isEnabled: false,
        isPendingApproval: false,
        name: "Voice Two",
      },
    ]);

    // Disabling first lets second turn on.
    await setPluginEnabled("voice-one", false, pluginsDir);
    expect(findEnabledLiveVoicePlugin(pluginsDir)).toBeUndefined();
    await setPluginEnabled("voice-two", true, pluginsDir);
    expect(findEnabledLiveVoicePlugin(pluginsDir)?.id).toBe("voice-two");
  });
});
